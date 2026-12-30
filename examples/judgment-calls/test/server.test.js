const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { spawn } = require('node:child_process');

const SESSION = '11111111-2222-4333-8444-555555555555';
const ADDED_AT = '2026-01-01T00:00:00.000Z';
const call = { input: 'call', state: 'open', data: { title: 't', why: 'w', options: [{ name: 'A' }, { name: 'B' }] } };

async function freePort() {
  const s = http.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  await new Promise((done) => s.close(done));
  return port;
}

async function setup(t) {
  const port = await freePort();
  const record = { addedAt: ADDED_AT, requests: { c1: call, c2: call }, pushes: [] };
  const posts = [];
  const board = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method === 'POST') {
      posts.push([req.url, JSON.parse(body)]);
      Object.assign(record, JSON.parse(body));
    }
    const entry = (id, at, relay) => ({ id, url: `http://localhost:${at}/?cwd={cwd}`, relay });
    res.end(JSON.stringify(req.url.startsWith('/api/addons?') ? { session: [entry('other', port + 1, true), entry('a1', port, true)], global: [entry('bare', port, false)] } : { record }));
  });
  board.listen(0, '127.0.0.1');
  await once(board, 'listening');
  const child = spawn(process.execPath, [path.join(__dirname, '../server.js')], { env: { ...process.env, PORT: String(port), CCK_URL: `http://127.0.0.1:${board.address().port}` } });
  t.after(async () => {
    child.kill();
    await once(child, 'exit');
    board.close();
    board.closeAllConnections();
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; !(await fetch(base).catch(() => null)); i++) {
    assert.ok(i < 100, 'the server did not start');
    await new Promise((done) => setTimeout(done, 50));
  }
  const mark = async (marks, { session = SESSION, addedAt = ADDED_AT, headers } = {}) =>
    (await fetch(`${base}/marks`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ session, addedAt, marks }) })).status;
  return { base, port, posts, record, mark };
}

test('marks sent together all reach the record of this add-on', async (t) => {
  const { mark, posts, record } = await setup(t);
  const statuses = await Promise.all([mark({ c1: { state: 'seen', on: 'c1' } }), mark({ c2: { state: 'kept', on: 'c2' } })]);
  assert.deepStrictEqual(statuses, [200, 200]);
  assert.deepStrictEqual(record.data.marks, { c1: { state: 'seen', on: 'c1' }, c2: { state: 'kept', on: 'c2' } });
  assert.ok(posts.every(([url]) => url === `/api/addons/a1/relay/${SESSION}`));
});

test('bad marks, another site and an unknown record are refused', async (t) => {
  const { mark, posts } = await setup(t);
  const seen = { c1: { state: 'seen', on: 'c1' } };
  assert.strictEqual(await mark({ c1: { state: 'done', on: 'c1' } }), 400);
  assert.strictEqual(await mark({}), 400);
  assert.strictEqual(await mark(seen, { session: '../x' }), 400);
  assert.strictEqual(await mark(seen, { headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403);
  assert.strictEqual(await mark(seen, { headers: { 'Content-Type': 'text/plain' } }), 415);
  assert.strictEqual(await mark(seen, { addedAt: 'another record' }), 404);
  assert.deepStrictEqual(posts, []);
});

test('the page has the policy that closes the network, and only listed files are served', async (t) => {
  const { base, port } = await setup(t);
  const page = await fetch(base);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'.*frame-src 'none'/);
  assert.strictEqual((await fetch(`${base}/server.js`)).status, 404);
  const status = await new Promise((done) => http.get({ port, host: '127.0.0.1', headers: { Host: 'evil.example' } }, (res) => done(res.resume().statusCode)));
  assert.strictEqual(status, 403);
});

test('the board gets the number of unsettled calls of a record', async (t) => {
  const { base, posts, record } = await setup(t);
  const ask = async (body, headers = { 'Content-Type': 'application/json' }) => fetch(`${base}/unsettled`, { method: 'POST', headers, body });
  const big = { ...record, data: { marks: { c1: { state: 'kept', on: 'c1' } } }, more: 'x'.repeat(800 * 1024) };
  assert.deepStrictEqual(await (await ask(JSON.stringify({ sessionId: SESSION, record: big }))).json(), { count: 1 });
  assert.strictEqual((await ask('{')).status, 400);
  assert.strictEqual((await ask('{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.strictEqual((await fetch(`${base}/unsettled`)).status, 405);
  assert.deepStrictEqual(posts, []);
});
