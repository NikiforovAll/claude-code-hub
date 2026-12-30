import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { extName, typeOf } from './plugin/plugins/hubsidian/lib/links.mjs';
import { fileIn, readNote } from './plugin/plugins/hubsidian/lib/files.mjs';
import { search } from './plugin/plugins/hubsidian/lib/search.mjs';
import { fail, vaultOf } from './vaults.mjs';

const port = Number(process.env.PORT) || 4173;
const here = path.dirname(fileURLToPath(import.meta.url));
const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const OWN = /^\/(?:index\.html|cck-addon\.js|(?:app|vendor|plugin\/plugins\/hubsidian\/lib)\/[a-z0-9.-]+\.(?:mjs|js|css)|vendor\/katex\/(?:katex\.min\.(?:js|css)|fonts\/[a-z0-9_-]+\.woff2))$/i;
const TYPES = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', woff2: 'font/woff2' };
const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: https:; media-src 'self'; font-src 'self' data:; frame-src 'self'; base-uri 'none'; form-action 'none'";
const FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";
// A browser shows no PDF in a sandbox. Its viewer runs nothing of this origin.
const PDF_CSP = "default-src 'none'; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'";
const compress = promisify(gzip);

const row = ({ path: file, name, description, tags, error }) => ({ path: file, name, description, tags, error });

// A route gives the JSON to send, or writes the response itself.
const routes = {
  events,
  file,
  async note({ vault, params }) {
    await vault.listed;
    const name = params.get('path') ?? '';
    if (!vault.index.files.has(name) || !(await fileIn(vault.root, name))) throw fail(404, 'file');
    const { links, code, ...note } = vault.index.notes.get(name) ?? (await readNote(vault.root, name));
    return note;
  },
  async files({ vault }) {
    await vault.listed;
    return [...vault.index.files];
  },
  async list({ vault }) {
    await vault.ready;
    return vault.index.ordered().map(({ name, notes }) => ({ name, notes: notes.map(row) }));
  },
  async backlinks({ vault, params }) {
    await vault.ready;
    return vault.index.backlinks(params.get('path') ?? '').map(({ from, line }) => {
      const note = vault.index.notes.get(from);
      return { path: from, name: note.name, line, text: note.text.split('\n')[line - 1]?.slice(0, 2000) ?? '' };
    });
  },
  async search({ vault, params }) {
    await vault.ready;
    return search(vault.index.notes, (params.get('q') ?? '').slice(0, 500));
  },
};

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
    if (req.method !== 'GET') throw fail(405, 'method');
    const { pathname, searchParams: params } = new URL(req.url, 'http://localhost');
    if (pathname.startsWith('/api/')) {
      if (!['same-origin', 'none'].includes(req.headers['sec-fetch-site'] ?? 'none')) throw fail(403, 'site');
      if (req.headers.origin && !allowedHosts.has(req.headers.origin.replace(/^http:\/\//, ''))) throw fail(403, 'origin');
      const route = pathname.slice(5);
      if (!Object.hasOwn(routes, route)) throw fail(404, 'route');
      const vault = await vaultOf(params.get('root'));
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
