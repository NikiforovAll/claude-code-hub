import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { createCollections } from './collection.mjs';
import { drawingAt, fail, findDrawings, folderAt, hashOf, isInside, isSame, readDrawing, writeDrawing } from './files.mjs';
import { addTo, emptyDrawing } from './plugin/plugins/excalidraw/lib/scene.mjs';
import { roomIfOpen, roomOf } from './rooms.mjs';

const MAX_BODY = 20 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const JOB_MS = 10_000;
const DAY_MS = 86_400_000;
const port = Number(process.env.PORT) || 4174;
const here = import.meta.dirname;
const pictures = path.join(fs.realpathSync.native(os.tmpdir()), 'cck-excalidraw');
const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const OWN = /^\/(?:index\.html|app\/[a-z0-9.-]+\.(?:mjs|js|css)|plugin\/plugins\/excalidraw\/lib\/scene\.mjs|vendor\/[a-z0-9_.-]+\.(?:js|css)|vendor\/fonts\/[a-z]+\/[a-z0-9_-]+\.woff2)$/i;
// esbuild puts a hash of the content in these names.
const UNCHANGING = /^\/vendor\/(?!entry\.js|excalidraw\.css)/;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const JSON_TYPE = 'application/json';
const CSP = [
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:",
  "connect-src 'self'; worker-src 'self' blob:; frame-src 'none'; base-uri 'none'; form-action 'none'",
  'frame-ancestors http://localhost:* http://127.0.0.1:*',
].join('; ');
const compress = promisify(gzip);
const jobs = new Map();
const collections = createCollections({ board: process.env.CCK_URL?.replace(/\/+$/, ''), port });

async function bodyOf(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw fail(413, 'large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function jsonOf(req) {
  try {
    return JSON.parse(await bodyOf(req)) ?? {};
  } catch (e) {
    throw e.status ? e : fail(400, 'json');
  }
}

// Where a request comes from: the session, its project and the folder for new drawings. Each can be missing.
// A browser says that the page sent it. The agent's script does not.
async function placeOf(params, headers) {
  const session = params.get('session') ?? '';
  if (session && !UUID.test(session)) throw fail(400, 'session');
  const project = params.get('project') ? await folderAt(null, params.get('project')) : null;
  const wanted = params.get('folder') || 'drawings';
  const folder = project || path.isAbsolute(wanted) ? await folderAt(project, wanted) : null;
  return { session, project, folder, room: session || project || '', byUser: headers['sec-fetch-site'] === 'same-origin' || !!headers.origin };
}

const isNear = ({ project, folder }, file) => [project, folder].some((dir) => dir && isInside(dir, file));

// The user may open every drawing. The agent may use one in the project or in the folder for new drawings, and one from
// elsewhere when it is on the list.
async function allowed(place, asked, base = place.project) {
  const file = await drawingAt(base, asked);
  if (place.byUser || isNear(place, file)) return file;
  const { drawings } = await collections.read(place);
  if (!drawings.some((d) => isSame(d.path, file))) throw fail(403, 'elsewhere');
  return file;
}

// The collection as the page and the script show it.
async function shown({ project, folder, room }, { rev, open, ...collection }) {
  roomIfOpen(room)?.follow(collection.drawings.map((d) => d.path), rev);
  const drawings = await Promise.all(collection.drawings.map(async (d) => ({ ...d, isMissing: !(await fs.promises.stat(d.path).catch(() => null)) })));
  return { rev, project, folder, open, drawings };
}

async function changed(place, edit) {
  const collection = await collections.change(place, edit);
  roomIfOpen(place.room)?.tell('collection', {});
  return shown(place, collection);
}

// The row of a drawing. A new one goes on top, and the others keep their places.
function rowOf(collection, file, isNew = false) {
  const old = collection.drawings.find((d) => isSame(d.path, file));
  if (old) return old;
  const row = { path: file, ...(isNew && { isNew }) };
  collection.drawings.unshift(row);
  return row;
}

function openIn(collection, file) {
  const row = rowOf(collection, file);
  delete row.isNew;
  collection.open = row.path;
}

// A drawing of the agent opens only when no other one is open.
function registerForAgent(collection, file) {
  if (collection.open) rowOf(collection, file, true);
  else openIn(collection, file);
}

const isOpenIn = ({ open }, file) => !!open && isSame(open, file);

// The page glows while the agent works on the drawing that is open.
function showAgent(place, file) {
  if (!place.byUser) roomIfOpen(place.room)?.tell('agent', { path: file });
}

const listWith = (edit) => async ({ place, params }) => {
  const file = await allowed(place, params.get('path'));
  if (!(await fs.promises.stat(file).catch(() => null))?.isFile()) throw fail(404, 'file');
  showAgent(place, file);
  const now = await changed(place, (c) => edit(c, file));
  return { ...now, isOpen: isOpenIn(now, file) };
};

// The pages hear of it at once. The watcher tells them only after the file has settled.
async function write(place, file, change) {
  const { hash } = await writeDrawing(file, change);
  roomIfOpen(place.room)?.wrote(file, hash);
  return { hash };
}

function events({ place, req, res }) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.write(': open\n\n');
  const leave = roomOf(place.room).join((type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
  req.on('close', leave);
  if (req.destroyed) leave();
}

// Asks one open page to do `work`, and waits for its answer.
function askPage(place, work) {
  const page = roomIfOpen(place.room)?.worker();
  if (!page) throw fail(503, 'no-page');
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      jobs.delete(id);
      reject(fail(504, 'slow-page'));
    }, JOB_MS);
    jobs.set(id, (answer) => {
      clearTimeout(timer);
      jobs.delete(id);
      if (answer.error) reject(fail(422, 'page', { message: String(answer.error).slice(0, 2000) }));
      else resolve(answer);
    });
    page('job', { id, ...work });
  });
}

const kinds = {
  async view({ place, file: target, body }) {
    const { png, missing } = await askPage(place, { kind: 'view', path: target, ids: body.ids });
    if (!png) throw fail(422, 'page', { message: 'The page made no picture' });
    const file = path.join(pictures, `${hashOf(target).slice(0, 24)}.png`);
    await fs.promises.mkdir(pictures, { recursive: true });
    await fs.promises.writeFile(file, png);
    return { png: file, missing };
  },
  async draw({ place, file, body }) {
    const { mermaid, shapes, replace } = body;
    const answer = await askPage(place, { kind: 'draw', path: file, mermaid, shapes, replace });
    let isNew = false;
    const { hash } = await write(place, file, (now) => {
      isNew = now === null;
      try {
        return addTo(now?.text, answer, { replace });
      } catch (e) {
        throw fail(409, 'draw', { message: e.message });
      }
    });
    // The drawing is on the disk now, so a board that does not answer is no reason to fail.
    const now = await changed(place, (c) => registerForAgent(c, file)).catch(() => null);
    return { path: file, hash, isNew, elements: answer.elements, isListed: !!now, isOpen: !!now && isOpenIn(now, file) };
  },
};

const routes = {
  'GET events': events,
  async 'GET collection'({ place }) {
    return shown(place, await collections.read(place));
  },
  // Every drawing of the project and of the folder for new ones. It walks the folders, so only a click asks for it.
  'GET search': ({ place }) => findDrawings([...new Set([place.project, place.folder])].filter(Boolean)),
  // A name for a new drawing that no file has.
  async 'GET name'({ place }) {
    let n = 1;
    while (fs.existsSync(path.join(place.folder, `drawing-${n}.excalidraw`))) n++;
    return { name: `drawing-${n}` };
  },
  'POST open': listWith(openIn),
  'POST add': listWith(registerForAgent),
  // Takes the drawing off the list. The file stays.
  async 'POST drop'({ place, params }) {
    const asked = params.get('path') ?? '';
    return changed(place, (c) => {
      c.drawings = c.drawings.filter((d) => !isSame(d.path, asked));
    });
  },
  async 'GET file'({ place, params }) {
    const file = await allowed(place, params.get('path'));
    const drawing = await readDrawing(file);
    if (!drawing) throw fail(404, 'file');
    return { path: file, ...drawing };
  },
  async 'PUT file'({ place, params, req }) {
    const file = await allowed(place, params.get('path'));
    const text = await bodyOf(req);
    return write(place, file, (now) => {
      if ((now?.hash ?? '') !== params.get('base')) throw fail(409, 'changed', { text: now?.text ?? null, hash: now?.hash ?? null });
      return text;
    });
  },
  // A new drawing. A name without a full path goes in the folder for new ones.
  async 'POST file'({ place, params }) {
    const file = await allowed(place, params.get('path'), place.folder);
    await write(place, file, (now) => {
      if (now) throw fail(409, 'exists');
      return emptyDrawing();
    });
    return changed(place, (c) => openIn(c, file));
  },
  async 'POST job'({ place, req }) {
    const body = await jsonOf(req);
    if (!Object.hasOwn(kinds, body.kind)) throw fail(400, 'kind');
    const file = await allowed(place, String(body.path ?? ''));
    showAgent(place, file);
    return kinds[body.kind]({ place, file, body });
  },
  async 'POST answer'({ params, req }) {
    const isPicture = req.headers['content-type'] === 'image/png';
    const answer = isPicture ? { png: await bodyOf(req), missing: params.getAll('missing') } : await jsonOf(req);
    const done = jobs.get(params.get('id'));
    if (!done) throw fail(404, 'job');
    done(answer);
    return {};
  },
};

const server = http.createServer(async (req, res) => {
  const send = async (status, type, body, headers = {}) => {
    // The answers of the API are for this computer, so zipping a large drawing only costs time.
    const zip = type !== TYPES['.woff2'] && type !== JSON_TYPE && body.length > 4096 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    const bytes = zip ? await compress(body, { level: 1 }) : body;
    res
      .writeHead(status, {
        'Content-Type': `${type}; charset=utf-8`,
        'Cache-Control': 'no-store',
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Referrer-Policy': 'no-referrer',
        ...headers,
        ...(zip && { 'Content-Encoding': 'gzip' }),
      })
      .end(bytes);
  };
  try {
    if (!allowedHosts.has(req.headers.host)) throw fail(403, 'host');
    const { pathname, searchParams: params } = new URL(req.url, 'http://localhost');
    if (pathname.startsWith('/api/')) {
      if (!['same-origin', 'none'].includes(req.headers['sec-fetch-site'] ?? 'none')) throw fail(403, 'site');
      if (req.headers.origin && !allowedHosts.has(req.headers.origin.replace(/^http:\/\//, ''))) throw fail(403, 'origin');
      const route = `${req.method} ${pathname.slice(5)}`;
      if (!Object.hasOwn(routes, route)) throw fail(404, 'route');
      const place = route === 'POST answer' ? null : await placeOf(params, req.headers);
      const body = await routes[route]({ place, params, req, res });
      if (body !== undefined) await send(200, JSON_TYPE, JSON.stringify(body));
      return;
    }
    if (req.method !== 'GET') throw fail(405, 'method');
    const own = pathname === '/' ? '/index.html' : pathname;
    if (!OWN.test(own)) throw fail(404, 'route');
    const file = path.join(here, own);
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat) throw fail(404, 'route');
    const type = TYPES[path.extname(own).toLowerCase()];
    if (UNCHANGING.test(own)) return await send(200, type, await fs.promises.readFile(file), { 'Cache-Control': 'max-age=31536000, immutable' });
    const etag = `"${stat.size}-${stat.mtimeMs}"`;
    if (req.headers['if-none-match'] === etag) return res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' }).end();
    await send(200, type, await fs.promises.readFile(file), { 'Cache-Control': 'no-cache', ETag: etag });
  } catch (e) {
    if (res.headersSent) return res.destroy();
    if (!e.status) console.error(e);
    await send(e.status ?? 500, JSON_TYPE, JSON.stringify({ code: e.status ? e.code : 'failed', ...e.more }), e.status === 413 ? { Connection: 'close' } : {});
  }
});
server.listen(port, '127.0.0.1');

async function dropOldPictures() {
  for (const name of await fs.promises.readdir(pictures).catch(() => [])) {
    const file = path.join(pictures, name);
    const stat = await fs.promises.stat(file).catch(() => null);
    if (stat?.isFile() && name.endsWith('.png') && Date.now() - stat.mtimeMs > DAY_MS) await fs.promises.rm(file, { force: true }).catch(() => {});
  }
}
dropOldPictures();
