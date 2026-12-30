const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const port = Number(process.env.PORT) || 4171;
const board = process.env.CCK_URL?.replace(/\/+$/, '');
const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const FILES = { '/': ['index.html', 'text/html'], '/cck-addon.js': ['cck-addon.js', 'text/javascript'] };
const MAX_BYTES = 3 * 1024 * 1024;
const SNIFF_BYTES = 8192;
// The board keeps a record under 900 KB.
const MAX_RECORD = 1024 * 1024;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const fail = (status, code) => Object.assign(new Error(code), { status, code });

async function ask(route, body) {
  const res = await fetch(board + route, {
    signal: AbortSignal.timeout(5000),
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  }).catch(() => null);
  if (!res?.ok) throw fail(502, 'board');
  return res.json();
}

async function* recordsOf(session) {
  if (!board) throw fail(502, 'board');
  if (!UUID.test(session ?? '')) throw fail(400, 'session');
  const lists = await ask(`/api/addons?session=${session}`);
  // Entries that start this server the same way share it, so CCK_ADDON_ID can name another session's entry.
  const mine = [...lists.session, ...(lists.project ?? []), ...lists.global].filter((a) => a.relay && URL.parse(a.url)?.port === String(port));
  for (const { id } of mine) {
    const route = `/api/addons/${encodeURIComponent(id)}/relay/${session}`;
    yield { route, record: (await ask(route)).record };
  }
}

// The root and the file come from the board's record, never from the caller: a caller can only name a note.
async function noteOf(session, request) {
  for await (const { record } of recordsOf(session)) {
    if (Object.hasOwn(record.requests, request)) return { root: record.data?.root, file: record.requests[request].data?.file };
  }
  throw fail(404, 'request');
}

// The page cannot write the record, and the board must know what does not wait for the user any more.
async function drop({ session, addedAt, ids }) {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw fail(400, 'ids');
  for await (const { route, record } of recordsOf(session)) {
    if (record.addedAt === addedAt) return ask(route, { data: { ...record.data, dropped: ids } });
  }
  throw fail(404, 'record');
}

// Keep it the same as `INPUTS`, `canDecide` and `dropped` in index.html.
const unsettledIn = ({ data, requests }) =>
  Object.entries(requests).filter(
    ([id, r]) => ['note', 'question'].includes(r.input) && r.state === 'open' && !(Object.hasOwn(data?.solved ?? {}, id) && data.solved[id]) && !data?.dropped?.includes(id),
  ).length;

async function bodyOf(req) {
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw fail(415, 'type');
  let text = '';
  for await (const chunk of req.setEncoding('utf8')) {
    text += chunk;
    if (text.length > MAX_RECORD) throw fail(413, 'large');
  }
  try {
    return JSON.parse(text) ?? {};
  } catch {
    throw fail(400, 'json');
  }
}

async function read({ root, file }) {
  if (!root || !path.isAbsolute(root) || !file) throw fail(403, 'root');
  const outside = (from, to) => {
    const rel = path.relative(from, to);
    return !rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  };
  const named = path.resolve(root, file);
  if (outside(path.resolve(root), named)) throw fail(403, 'outside');
  const [base, real] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(named)]);
  if (outside(base, real)) throw fail(403, 'outside');
  const stat = await fs.promises.stat(real);
  if (!stat.isFile()) throw fail(404, 'missing');
  if (stat.size > MAX_BYTES) throw fail(413, 'large');
  const data = await fs.promises.readFile(real);
  if (data.subarray(0, SNIFF_BYTES).includes(0)) throw fail(415, 'binary');
  return data;
}

http
  .createServer(async (req, res) => {
    const send = (status, type, body) =>
      res
        .writeHead(status, {
          'Content-Type': `${type}; charset=utf-8`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
        })
        .end(body);
    try {
      if (!allowedHosts.has(req.headers.host)) throw fail(403, 'host');
      const url = new URL(req.url, 'http://localhost');
      // The board asks after each write of a record.
      if (url.pathname === '/unsettled') {
        if (req.method !== 'POST') throw fail(405, 'method');
        const { record } = await bodyOf(req);
        return send(200, 'application/json', JSON.stringify({ count: unsettledIn(record) }));
      }
      if (url.pathname === '/dropped') {
        if (req.method !== 'POST') throw fail(405, 'method');
        if ((req.headers['sec-fetch-site'] ?? 'same-origin') !== 'same-origin') throw fail(403, 'site');
        await drop(await bodyOf(req));
        return send(200, 'application/json', '{}');
      }
      if (req.method !== 'GET') throw fail(405, 'method');
      if (url.pathname === '/file') {
        if ((req.headers['sec-fetch-site'] ?? 'same-origin') !== 'same-origin') throw fail(403, 'site');
        const q = url.searchParams;
        return send(200, 'text/plain', await read(await noteOf(q.get('session') ?? '', q.get('request') ?? '')));
      }
      const [file, type] = (Object.hasOwn(FILES, url.pathname) && FILES[url.pathname]) || [];
      if (!file) throw fail(404, 'route');
      send(200, type, await fs.promises.readFile(path.join(__dirname, file)));
    } catch (e) {
      const missing = e.code === 'ENOENT' || e.code === 'ENOTDIR';
      send(e.status ?? (missing ? 404 : 500), 'application/json', JSON.stringify({ code: missing ? 'missing' : e.status ? e.code : 'unreadable' }));
    }
  })
  .listen(port, '127.0.0.1');
