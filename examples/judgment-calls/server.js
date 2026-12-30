const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { withMarks, unsettledIn } = require('./calls.js');

const port = Number(process.env.PORT) || 4172;
const board = process.env.CCK_URL?.replace(/\/+$/, '');
const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const FILES = {
  '/': ['index.html', 'text/html'],
  '/cck-addon.js': ['cck-addon.js', 'text/javascript'],
  '/calls.js': ['calls.js', 'text/javascript'],
};
const MAX_BODY = 64 * 1024;
// The board keeps a record under 900 KB.
const MAX_RECORD = 1024 * 1024;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// The preview frames inherit this policy, and frame-src stops a link in one from loading another page.
const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; font-src data:; frame-src 'none'; base-uri 'none'; form-action 'none'";

const fail = (status, code) => Object.assign(new Error(code), { status, code });

async function ask(route, body) {
  const res = await fetch(board + route, {
    signal: AbortSignal.timeout(5000),
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  }).catch(() => null);
  if (!res?.ok) throw fail(502, 'board');
  return res.json();
}

// The page can only push, and each push is a prompt to the session. So its marks go through here, as the `data` of
// the record, which the agent reads with `addon read` and never writes.
async function mark({ session, addedAt, marks }) {
  if (!board) throw fail(502, 'board');
  if (!UUID.test(session ?? '')) throw fail(400, 'session');
  const ids = marks && typeof marks === 'object' ? Object.keys(marks) : [];
  if (!ids.length || ids.some((id) => !['seen', 'kept', 'cleared'].includes(marks[id]?.state))) throw fail(400, 'marks');
  const lists = await ask(`/api/addons?session=${session}`);
  // Entries that start this server the same way share it, so CCK_ADDON_ID can name another session's entry.
  const mine = [...lists.session, ...(lists.project ?? []), ...lists.global].filter((a) => a.relay && new URL(a.url).port === String(port));
  for (const { id } of mine) {
    const route = `/api/addons/${encodeURIComponent(id)}/relay/${session}`;
    const { record } = await ask(route);
    if (record.addedAt !== addedAt) continue;
    await ask(route, { data: { marks: withMarks(record, marks) } });
    return;
  }
  throw fail(404, 'record');
}

// One at a time: each is a read and a write of the same record.
let last = Promise.resolve();
const inTurn = (work) => {
  const run = last.then(work);
  last = run.catch(() => {});
  return run;
};

async function bodyOf(req, max = MAX_BODY) {
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw fail(415, 'type');
  let text = '';
  for await (const chunk of req.setEncoding('utf8')) {
    text += chunk;
    if (text.length > max) throw fail(413, 'large');
  }
  try {
    return JSON.parse(text) ?? {};
  } catch {
    throw fail(400, 'json');
  }
}

http
  .createServer(async (req, res) => {
    const send = (status, type, body) =>
      res
        .writeHead(status, {
          'Content-Type': `${type}; charset=utf-8`,
          'Cache-Control': 'no-store',
          'Content-Security-Policy': CSP,
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
        })
        .end(body);
    try {
      if (!allowedHosts.has(req.headers.host)) throw fail(403, 'host');
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname === '/marks') {
        if (req.method !== 'POST') throw fail(405, 'method');
        if ((req.headers['sec-fetch-site'] ?? 'same-origin') !== 'same-origin') throw fail(403, 'site');
        const body = await bodyOf(req);
        await inTurn(() => mark(body));
        return send(200, 'application/json', '{}');
      }
      // The board asks after each write of a record.
      if (pathname === '/unsettled') {
        if (req.method !== 'POST') throw fail(405, 'method');
        const { record } = await bodyOf(req, MAX_RECORD);
        return send(200, 'application/json', JSON.stringify({ count: unsettledIn(record) }));
      }
      if (req.method !== 'GET') throw fail(405, 'method');
      const [file, type] = (Object.hasOwn(FILES, pathname) && FILES[pathname]) || [];
      if (!file) throw fail(404, 'route');
      send(200, type, await fs.promises.readFile(path.join(__dirname, file)));
    } catch (e) {
      send(e.status ?? 500, 'application/json', JSON.stringify({ code: e.status ? e.code : 'failed' }));
    }
  })
  .listen(port, '127.0.0.1');
