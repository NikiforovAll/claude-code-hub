import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'excalidraw-test-'));
const root = path.join(base, 'drawings');
const outside = path.join(base, 'outside');
let server;
let port;

async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port: free } = probe.address();
  probe.close();
  await once(probe, 'close');
  return free;
}

// `fetch` sets Host and Origin itself, and refuses some free ports.
function call(method, route, { params = {}, body, headers = {}, at = root } = {}) {
  const query = new URLSearchParams({ project: at, folder: '.', ...params });
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: `${route}?${query}`, headers: { host: `localhost:${port}`, ...headers } }, async (res) => {
      let text = '';
      for await (const chunk of res) text += chunk;
      resolve({ status: res.statusCode, headers: res.headers, text, ...(/json/.test(res.headers['content-type']) && { json: JSON.parse(text) }) });
    });
    req.on('error', reject);
    req.end(body);
  });
}
const put = (name, text, hash) => call('PUT', '/api/file', { params: { path: name, base: hash }, body: text });
const get = (name) => call('GET', '/api/file', { params: { path: name } });

const change = (route, name, { isPage = false, ...more } = {}) => call('POST', `/api/${route}`, { params: { path: name }, headers: isPage ? { origin: `http://localhost:${port}` } : {}, ...more });
const full = (name) => path.join(root, name);

async function listen(at = root) {
  const heard = [];
  const req = http.get({ host: '127.0.0.1', port, path: `/api/events?${new URLSearchParams({ project: at })}`, headers: { host: `localhost:${port}` } });
  const [res] = await once(req, 'response');
  res.on('data', (d) => {
    for (const part of String(d).split('\n\n')) {
      const [, type, data] = part.match(/^event: (.*)\ndata: (.*)$/) ?? [];
      if (type) heard.push({ type, data: JSON.parse(data) });
    }
  });
  res.on('error', () => {});
  return { heard, stop: () => req.destroy() };
}

async function until(check) {
  for (let n = 0; n < 100; n++) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.fail(`never: ${check}`);
}

async function startServer(at, board = '') {
  const child = spawn(process.execPath, [path.join(import.meta.dirname, '../server.mjs')], { env: { ...process.env, CCK_URL: board, PORT: at }, stdio: 'inherit' });
  await until(() => call('GET', '/').catch(() => null));
  return child;
}

before(async () => {
  for (const dir of [root, outside, path.join(root, 'shop'), path.join(root, 'node_modules'), path.join(root, '.git')]) fs.mkdirSync(dir, { recursive: true });
  for (const file of ['a.excalidraw', 'shop/b.excalidraw', 'node_modules/c.excalidraw', '.git/d.excalidraw', 'notes.txt']) fs.writeFileSync(path.join(root, file), '{"elements": []}');
  fs.writeFileSync(path.join(outside, 'secret.excalidraw'), 'secret');
  fs.symlinkSync(outside, path.join(root, 'way-out'), 'junction');
  port = await freePort();
  server = await startServer(port);
});

after(async () => {
  server.kill();
  await once(server, 'exit');
  await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('the search finds the drawings, without node_modules, dot folders and links', async () => {
  const { json } = await call('GET', '/api/search');
  assert.deepEqual(json.files.toSorted(), [full('a.excalidraw'), full('shop/b.excalidraw')]);
  assert.equal(json.more, false);
});

test('the search also finds the folder for new drawings outside the project, once', async () => {
  const find = async (at, folder) => (await call('GET', '/api/search', { at, params: { folder } })).json.files.length;
  assert.equal(await find(path.join(root, 'shop'), outside), 2);
  assert.equal(await find(root, 'shop'), 2);
});

test('the list: open, add, drop', async () => {
  const at = path.join(base, 'listing');
  fs.mkdirSync(at);
  for (const name of ['one', 'two', 'three']) fs.writeFileSync(path.join(at, `${name}.excalidraw`), '{}');
  const names = ({ json }) => json.drawings.map((d) => path.basename(d.path, '.excalidraw') + (d.isNew ? ' new' : '') + (d.isMissing ? ' missing' : ''));
  const open = ({ json }) => json.open && path.basename(json.open, '.excalidraw');
  let got = await change('add', 'one.excalidraw', { at });
  assert.deepEqual([names(got), open(got)], [['one'], 'one'], 'nothing was open, so it opens');
  got = await change('add', 'two.excalidraw', { at });
  assert.deepEqual([names(got), open(got)], [['two new', 'one'], 'one'], 'the open one stays');
  got = await change('open', 'two.excalidraw', { at });
  assert.deepEqual([names(got), open(got)], [['two', 'one'], 'two']);
  if (process.platform === 'win32') {
    got = await change('open', path.join(at, 'ONE.excalidraw').toUpperCase(), { at });
    assert.deepEqual([names(got), open(got)], [['two', 'one'], 'one'], 'the same file in capitals');
  }
  got = await change('drop', path.join(at, open(got) + '.excalidraw'), { at });
  assert.deepEqual([got.json.drawings.length, open(got)], [1, null]);
  assert.equal(fs.readdirSync(at).length, 3, 'the files stay');
  fs.rmSync(got.json.drawings[0].path);
  assert.match(names(await call('GET', '/api/collection', { at }))[0], / missing$/);
  assert.equal((await change('open', 'nowhere.excalidraw', { at })).status, 404);
});

test('a full list keeps the open drawing', async () => {
  const at = path.join(base, 'full');
  fs.mkdirSync(at);
  let got;
  for (let n = 0; n <= 200; n++) {
    fs.writeFileSync(path.join(at, `${n}.excalidraw`), '{}');
    got = await change('add', `${n}.excalidraw`, { at });
  }
  assert.equal(got.json.drawings.length, 200);
  assert.equal(got.json.open, path.join(at, '0.excalidraw'));
  assert.equal(got.json.drawings.at(-1).path, got.json.open);
});

test('a page hears of a draw at once, and of each change in order', async () => {
  const at = path.join(base, 'quick');
  fs.mkdirSync(at);
  const page = await listen(at);
  const made = await change('file', 'x.excalidraw', { at, params: { folder: '.', path: 'x.excalidraw' } });
  await until(() => page.heard.length > 1);
  assert.deepEqual(page.heard.slice(0, 2).map((e) => e.type), ['changed', 'collection']);
  page.heard.length = 0;
  await change('add', made.json.open, { at, isPage: true });
  assert.ok(!page.heard.some((e) => e.type === 'agent'), 'the user is not the agent');
  await change('add', made.json.open, { at });
  await until(() => page.heard.some((e) => e.type === 'agent' && e.data.path === made.json.open));
  page.heard.length = 0;
  fs.writeFileSync(made.json.open, '{"elements": []}');
  await until(() => page.heard.some((e) => e.type === 'agent'));
  assert.ok((await change('drop', made.json.open, { at })).json.rev > made.json.rev);
  page.stop();
});

test('an outside drawing opens for the user only, and then the agent can use it', async () => {
  const at = path.join(base, 'inner');
  const file = path.join(outside, 'mine.excalidraw');
  fs.mkdirSync(at);
  fs.writeFileSync(file, '{}');
  const read = (headers) => call('GET', '/api/file', { at, params: { path: file }, headers });
  for (const route of ['open', 'add', 'file']) assert.equal((await change(route, file, { at })).status, 403, route);
  assert.equal((await read()).status, 403);
  assert.equal((await change('open', file, { at, isPage: true })).status, 200);
  assert.equal((await read()).status, 200);
  assert.equal((await change('add', file, { at })).status, 200);
  await change('drop', file, { at });
  assert.equal((await read()).status, 403);
  const byPage = { 'sec-fetch-site': 'same-origin' };
  const { hash } = (await read(byPage)).json;
  const saved = await call('PUT', '/api/file', { at, params: { path: file, base: hash }, headers: byPage, body: '{"elements": []}' });
  assert.equal(saved.status, 200, 'another page of the user can still save it');
  fs.rmSync(file);
});

test('a new drawing goes in the folder of the setting, relative or full', async () => {
  const at = path.join(base, 'fresh');
  const elsewhere = path.join(base, 'elsewhere');
  fs.mkdirSync(at);
  const make = async (folder) => (await change('file', 'x.excalidraw', { at, params: { folder, path: 'x.excalidraw' } })).json.open;
  assert.equal(await make(''), path.join(at, 'drawings', 'x.excalidraw'));
  assert.equal(await make('docs/pictures'), path.join(at, 'docs', 'pictures', 'x.excalidraw'));
  assert.equal(await make(elsewhere), path.join(elsewhere, 'x.excalidraw'));
  assert.equal((await call('GET', '/api/name', { at, params: { folder: '' } })).json.name, 'drawing-1');
});

test('a page hears when a drawing on the list goes and comes back with its folder', async () => {
  const at = path.join(base, 'moving');
  const file = path.join(at, 'deep', 'x.excalidraw');
  const write = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}');
  };
  write();
  await change('open', file, { at });
  const page = await listen(at);
  await call('GET', '/api/collection', { at });
  fs.rmSync(path.dirname(file), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await until(() => page.heard.some((e) => e.type === 'changed' && e.data.hash === null));
  page.heard.length = 0;
  write();
  await until(() => page.heard.some((e) => e.type === 'changed' && e.data.hash) && page.heard.some((e) => e.type === 'collection'));
  page.stop();
});

test('with a board, the list is in the record of the session', async () => {
  const session = '11111111-2222-4333-8444-555555555555';
  let record = { rev: 3, data: null };
  let refusals = 1;
  let own;
  const board = http.createServer(async (req, res) => {
    const answer = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url.startsWith('/api/addons?')) return answer(200, { session: [{ id: 'other', relay: true, url: 'http://localhost:1/' }, { id: 'a1', relay: true, url: `http://localhost:${own}/` }], project: null, global: [] });
    if (req.url !== `/api/addons/a1/relay/${session}`) return answer(404, {});
    if (req.method === 'GET') return answer(200, { record });
    const body = JSON.parse((await req.toArray()).join(''));
    if (body.rev !== record.rev || refusals-- > 0) return answer(409, {});
    record = { rev: record.rev + 1, data: body.data };
    answer(200, { rev: record.rev });
  });
  board.listen(0, '127.0.0.1');
  await once(board, 'listening');
  own = await freePort();
  const first = port;
  port = own;
  let child;
  try {
    child = await startServer(own, `http://127.0.0.1:${board.address().port}`);
    const all = await Promise.all(['a.excalidraw', 'shop/b.excalidraw'].map((name) => change('open', name, { params: { session, path: name } })));
    assert.deepEqual(all.map((r) => r.status), [200, 200]);
    assert.deepEqual(record.data.drawings.map((d) => d.path).toSorted(), [full('a.excalidraw'), full('shop/b.excalidraw')]);
    assert.equal(record.rev, 5);
    assert.equal((await call('GET', '/api/collection', { params: { session } })).json.open, record.data.open);
    board.closeAllConnections();
    board.close();
    await once(board, 'close');
    assert.equal((await change('drop', full('a.excalidraw'), { params: { session, path: full('a.excalidraw') } })).status, 502);
  } finally {
    port = first;
    child?.kill();
    board.close();
  }
});

test('paths outside the project, or are no drawing, are refused', async () => {
  const bad = ['../outside/secret.excalidraw', path.join(outside, 'secret.excalidraw'), 'way-out/secret.excalidraw', 'way-out/new.excalidraw', 'notes.txt', '', 'a.txt:b.excalidraw', '//host/share/a.excalidraw', 'a\0.excalidraw'];
  for (const name of bad) {
    assert.equal((await get(name)).status, 403, `GET ${name}`);
    assert.equal((await put(name, 'x', '')).status, 403, `PUT ${name}`);
  }
  assert.equal(fs.readFileSync(path.join(outside, 'secret.excalidraw'), 'utf8'), 'secret');
  assert.deepEqual(fs.readdirSync(outside), ['secret.excalidraw']);
  for (const at of ['drawings', '\\\\host\\share']) assert.equal((await call('GET', '/api/search', { at })).status, 400, at);
});

test('a full path inside the folder is fine', async () => {
  const { json } = await get(path.join(root, 'shop', 'b.excalidraw'));
  assert.equal(json.path, full('shop/b.excalidraw'));
});

test('a write needs the hash of the text it replaces, and a 409 brings the new text', async () => {
  assert.equal((await call('POST', '/api/file', { params: { path: 'new/flow.excalidraw' } })).status, 200);
  const made = await get('new/flow.excalidraw');
  assert.equal((await call('POST', '/api/file', { params: { path: 'new/flow.excalidraw' } })).status, 409);
  const first = await put('new/flow.excalidraw', '{"elements": [1]}', made.json.hash);
  assert.equal(first.status, 200);
  const late = await put('new/flow.excalidraw', '{"elements": [2]}', made.json.hash);
  assert.equal(late.status, 409);
  assert.deepEqual([late.json.text, late.json.hash], ['{"elements": [1]}', first.json.hash]);
  assert.deepEqual(fs.readdirSync(path.join(root, 'new')), ['flow.excalidraw']);
});

test('of many writes at once with one hash, one wins', async () => {
  await call('POST', '/api/file', { params: { path: 'race.excalidraw' } });
  const { json } = await get('race.excalidraw');
  const all = await Promise.all(Array.from({ length: 10 }, (_, n) => put('race.excalidraw', `{"elements": [${n}]}`, json.hash)));
  assert.equal(all.filter((r) => r.status === 200).length, 1);
  const won = all.findIndex((r) => r.status === 200);
  assert.equal(fs.readFileSync(path.join(root, 'race.excalidraw'), 'utf8'), `{"elements": [${won}]}`);
});

test('an equal text is not written', async () => {
  const { json } = await get('a.excalidraw');
  const old = new Date(2020, 1, 1);
  fs.utimesSync(path.join(root, 'a.excalidraw'), old, old);
  assert.equal((await put('a.excalidraw', json.text, json.hash)).status, 200);
  assert.equal(fs.statSync(path.join(root, 'a.excalidraw')).mtimeMs, old.getTime());
});

test('other sites and other host names are refused', async () => {
  for (const headers of [{ origin: 'https://example.com' }, { origin: 'http://localhost:1' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { host: 'example.com' }]) {
    assert.equal((await call('GET', '/api/search', { headers })).status, 403, JSON.stringify(headers));
  }
});

test('a body over 20 MB is refused', async () => {
  const { json } = await get('a.excalidraw');
  const big = await put('a.excalidraw', Buffer.alloc(20 * 1024 * 1024 + 1, 'x'), json.hash).catch((e) => e);
  assert.ok(big.status === 413 || ['ECONNRESET', 'EPIPE', 'ECONNABORTED'].includes(big.code), String(big.code ?? big.status));
  assert.equal(fs.readFileSync(path.join(root, 'a.excalidraw'), 'utf8'), json.text);
});

test('only the files of the page are served', async () => {
  for (const name of ['/server.mjs', '/files.mjs', '/addon.json', '/app/../server.mjs', '/vendor/%2e%2e/server.mjs', '/test/server.test.mjs']) assert.equal((await call('GET', name)).status, 404, name);
  const page = await call('GET', '/');
  assert.match(page.headers['content-security-policy'], /connect-src 'self'/);
});

test('a page hears of a change by another program', async () => {
  await change('open', 'shop/b.excalidraw');
  const page = await listen();
  await call('GET', '/api/collection');
  await new Promise((r) => setTimeout(r, 200));
  fs.writeFileSync(path.join(root, 'shop', 'b.excalidraw'), '{"elements": [5]}');
  const { hash } = (await get('shop/b.excalidraw')).json;
  await until(() => page.heard.some((e) => e.type === 'changed' && e.data.path === full('shop/b.excalidraw') && e.data.hash === hash));
  page.stop();
});

test('view and draw need an open page, and give the error of the page', async () => {
  const at = path.join(base, 'other');
  fs.mkdirSync(at);
  const ask = (kind) => call('POST', '/api/job', { at, body: JSON.stringify({ kind, path: 'x.excalidraw' }) });
  assert.deepEqual([(await ask('view')).status, (await ask('erase')).status], [503, 400]);
  const page = await listen(at);
  const answer = ask('draw');
  const job = await until(() => page.heard.find((e) => e.type === 'job'));
  await call('POST', '/api/answer', { params: { id: job.data.id }, body: JSON.stringify({ error: 'Bad diagram' }) });
  const { status, json } = await answer;
  assert.deepEqual([status, json.message], [422, 'Bad diagram']);
  assert.equal(fs.existsSync(path.join(at, 'x.excalidraw')), false);
  page.stop();
});
