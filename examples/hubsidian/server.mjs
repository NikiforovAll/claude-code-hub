import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { extName, isBase, isNote, keyOf, noteName, typeOf } from './plugin/plugins/hubsidian/lib/links.mjs';
import { runBase } from './plugin/plugins/hubsidian/lib/base.mjs';
import { fileIn, readNote, readStats, readText } from './plugin/plugins/hubsidian/lib/files.mjs';
import { mentionsOf } from './plugin/plugins/hubsidian/lib/mentions.mjs';
import { MAX_QUERY } from './plugin/plugins/hubsidian/lib/query.mjs';
import { search } from './plugin/plugins/hubsidian/lib/search.mjs';
import { isKnown } from './obsidian.mjs';
import { createRelay } from './relay.mjs';
import { timeOf } from './app/seen.mjs';
import { waitingIn } from './app/threads.mjs';
import { fail, findVaults, vaultOf, vaultsAmong } from './vaults.mjs';

const MAX_ROWS = 5000;
const MAX_LINKS = 200;
const MAX_BASE_FILE = 1024 * 1024;
const MAX_BODY = 80_000;
// The board keeps a record under 900 KB.
const MAX_RECORD = 1024 * 1024;
const port = Number(process.env.PORT) || 4173;
const here = path.dirname(fileURLToPath(import.meta.url));
const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const OWN = /^\/(?:index\.html|cck-addon\.js|(?:app|vendor|plugin\/plugins\/hubsidian\/lib)\/[a-z0-9.-]+\.(?:mjs|js|css)|vendor\/katex\/(?:katex\.min\.(?:js|css)|fonts\/[a-z0-9_-]+\.woff2))$/i;
const TYPES = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', woff2: 'font/woff2' };
// The board and the hub show the page in a frame.
const FRAMED_BY = 'frame-ancestors http://localhost:* http://127.0.0.1:*';
const PAGE_CSP = `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: https:; media-src 'self'; font-src 'self' data:; frame-src 'self'; base-uri 'none'; form-action 'none'; ${FRAMED_BY}`;
const FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";
// A browser shows no PDF in a sandbox. Its viewer runs nothing of this origin.
const PDF_CSP = `default-src 'none'; style-src 'unsafe-inline'; object-src 'self'; ${FRAMED_BY}`;
const compress = promisify(gzip);

// Stops work that a note or a search made too slow, because it would hold up the pages of all vaults.
const MAX_WORK_MS = 2000;
const sandbox = vm.createContext({});
const runWork = new vm.Script('run()');
function limited(run) {
  sandbox.run = run;
  try {
    return runWork.runInContext(sandbox, { timeout: MAX_WORK_MS });
  } catch (e) {
    throw e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? fail(503, 'slow') : e;
  } finally {
    sandbox.run = null;
  }
}

const row = ({ path: file, name, description, tags, error }) => ({ path: file, name, description, tags, error });

const firstOf = (rows, toRow) => ({ total: rows.size, results: [...rows.values()].slice(0, MAX_LINKS).map(toRow) });

// A route gives the JSON to send, or writes the response itself. Those in `NO_ROOT` are not about the vault in `root`.
const NO_ROOT = new Set(['vaults', 'opened']);
const routes = {
  vaults: ({ params }) => findVaults(params.get('project')),
  opened: ({ params }) => vaultsAmong(params.getAll('path')),
  events,
  file,
  async note({ vault, params }) {
    await vault.listed;
    const name = params.get('path') ?? '';
    if (!vault.index.files.has(name) || !(await fileIn(vault.root, name))) throw fail(404, 'file');
    const { links, code, ...note } = vault.index.notes.get(name) ?? (await readNote(vault.root, name));
    return note;
  },
  obsidian: async ({ params }) => ({ known: await isKnown(path.resolve(params.get('root'))) }),
  async files({ vault }) {
    await vault.listed;
    return [...vault.index.files];
  },
  async list({ vault }) {
    await vault.ready;
    return vault.index.ordered(vault.index.listed()).map(({ name, notes }) => ({ name, notes: notes.map(row) }));
  },
  // The groups of the list without the bases. Each note has its change time and the notes that it links to.
  async map({ vault }) {
    await vault.ready;
    const { index } = vault;
    const linksOf = (from) => [...new Set(index.outgoing(from).map(({ to }) => to))].filter((to) => to && to !== from && isNote(to));
    const groups = index.ordered(index.listed().filter(({ path }) => isNote(path)));
    return groups.map(({ name, notes }) => ({ name, notes: notes.map((n) => ({ path: n.path, name: n.name, description: n.description, time: timeOf(n), links: linksOf(n.path) })) }));
  },
  // Each line of another note that links to the note, once.
  async backlinks({ vault, params }) {
    await vault.ready;
    const rows = new Map(vault.index.backlinks(params.get('path') ?? '').map((link) => [`${link.line} ${link.from}`, link]));
    const linesOf = new Map();
    return firstOf(rows, ({ from, line }) => {
      const note = vault.index.notes.get(from);
      if (!linesOf.has(from)) linesOf.set(from, note.text.split('\n'));
      return { path: from, name: note.name, line, text: linesOf.get(from)[line - 1]?.slice(0, 2000) ?? '' };
    });
  },
  // Each file that the note links to, once. One that is not in the vault has no path.
  async outgoing({ vault, params }) {
    await vault.ready;
    const from = params.get('path') ?? '';
    const links = new Map();
    for (const { to, path: wanted } of vault.index.outgoing(from)) {
      if (to !== from) links.set(to ?? `?${keyOf(wanted)}`, { path: to, name: to ? noteName(to) : wanted });
    }
    return firstOf(links, (link) => link);
  },
  async mentions({ vault, params }) {
    await vault.ready;
    return limited(() => mentionsOf(vault.index.notes, params.get('path') ?? ''));
  },
  async search({ vault, params }) {
    await vault.ready;
    const isBlock = params.has('block');
    return limited(() => search(isBlock ? vault.index.notes.values() : vault.index.listed(), (params.get('q') ?? '').slice(0, MAX_QUERY), { isBlock }));
  },
  // The table of a base, which is a file or the `text` of a block. `from` is the file that shows it.
  async base({ vault, params }) {
    await vault.ready;
    const { root, index } = vault;
    const name = params.get('path');
    let text = params.get('text') ?? '';
    if (name !== null) {
      if (!isBase(name) || !index.files.has(name) || !(await fileIn(root, name))) throw fail(404, 'file');
      const read = await readText(root, name, MAX_BASE_FILE);
      if (read.error) return { views: [], error: `${read.error}.` };
      text = read.text;
    }
    const sort = params.has('sort') ? { id: params.get('sort'), isDown: params.get('down') === '1' } : null;
    if (/size|[cm]time/.test(text)) await readStats(index, root);
    return limited(() => runBase(index, text, { view: params.get('view') ?? '', sort, from: params.get('from') ?? '', max: Math.min(Number(params.get('max')) || MAX_ROWS, MAX_ROWS) }));
  },
};

const relay = createRelay({ board: process.env.CCK_URL?.replace(/\/+$/, ''), port });
// Routes that take a JSON body. None of them writes in the vault.
const posts = {
  resolved: { run: relay.resolve, max: MAX_BODY },
  deleted: { run: relay.remove, max: MAX_BODY },
  drafts: { run: relay.drafts, max: MAX_BODY },
  // The board asks after each write of a record.
  unsettled: { run: ({ record }) => ({ count: waitingIn(record) }), max: MAX_RECORD },
};

async function bodyOf(req, max) {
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

async function events({ vault, req, res }) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.write(': open\n\n');
  const leave = vault.join((event) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
    if (event.gone) res.end();
  });
  req.on('close', leave);
  if (req.destroyed) leave();
}

// The bytes that a `Range` header asks for, as {start, end}. Null when there are none, undefined without a usable header.
function rangeOf(header, size) {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(header ?? '') ?? [];
  if (!from && !to) return undefined;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

async function file({ vault, params, req, res }) {
  const name = params.get('path') ?? '';
  const type = typeOf(name);
  if (!type) throw fail(415, 'type');
  const real = await fileIn(vault.root, name);
  if (!real) throw fail(404, 'file');
  const handle = await fs.promises.open(real);
  const stat = await handle.stat();
  if (!stat.isFile()) {
    await handle.close();
    throw fail(404, 'file');
  }
  const range = rangeOf(req.headers.range, stat.size);
  if (range === null) {
    await handle.close();
    res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end();
    return;
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': type,
    'Content-Length': range ? range.end - range.start + 1 : stat.size,
    ...(range && { 'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}` }),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': type === 'application/pdf' ? PDF_CSP : FILE_CSP,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  const stream = handle.createReadStream(range);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

const server = http.createServer(async (req, res) => {
  const send = async (status, type, body, etag) => {
    const zip = type !== TYPES.woff2 && body.length > 4096 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    const bytes = zip ? await compress(body, { level: 1 }) : body;
    res
      .writeHead(status, {
        'Content-Type': `${type}; charset=utf-8`,
        'Cache-Control': etag ? 'no-cache' : 'no-store',
        ...(etag && { ETag: etag }),
        'Content-Security-Policy': PAGE_CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Referrer-Policy': 'no-referrer',
        ...(zip && { 'Content-Encoding': 'gzip' }),
      })
      .end(bytes);
  };
  try {
    if (!allowedHosts.has(req.headers.host)) throw fail(403, 'host');
    const { pathname, searchParams: params } = new URL(req.url, 'http://localhost');
    const post = pathname.startsWith('/api/') && Object.hasOwn(posts, pathname.slice(5)) ? posts[pathname.slice(5)] : null;
    if (req.method !== (post ? 'POST' : 'GET')) throw fail(405, 'method');
    if (pathname.startsWith('/api/')) {
      if (!['same-origin', 'none'].includes(req.headers['sec-fetch-site'] ?? 'none')) throw fail(403, 'site');
      if (req.headers.origin && !allowedHosts.has(req.headers.origin.replace(/^http:\/\//, ''))) throw fail(403, 'origin');
      if (post) return await send(200, 'application/json', JSON.stringify(await post.run(await bodyOf(req, post.max))));
      const route = pathname.slice(5);
      if (!Object.hasOwn(routes, route)) throw fail(404, 'route');
      // A picture in a note can have any address here, and an open `events` would use up the connections of the browser.
      if (route !== 'file' && !['empty', 'document'].includes(req.headers['sec-fetch-dest'] ?? 'empty')) throw fail(403, 'use');
      const vault = NO_ROOT.has(route) ? null : await vaultOf(params.get('root'));
      const body = await routes[route]({ vault, params, req, res });
      if (body !== undefined) await send(200, 'application/json', JSON.stringify(body));
      return;
    }
    const own = pathname === '/' ? '/index.html' : pathname;
    if (!OWN.test(own)) throw fail(404, 'route');
    const file = path.join(here, own);
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat) throw fail(404, 'route');
    const etag = `"${stat.size}-${stat.mtimeMs}"`;
    if (req.headers['if-none-match'] === etag) return res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' }).end();
    await send(200, TYPES[extName(own)], await fs.promises.readFile(file), etag);
  } catch (e) {
    if (res.headersSent) return res.destroy();
    await send(e.status ?? 500, 'application/json', JSON.stringify({ code: e.status ? e.code : 'failed' }));
  }
});
server.listen(port, '127.0.0.1');
