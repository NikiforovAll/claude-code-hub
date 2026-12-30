const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { spawn } = require('node:child_process');

const SESSION = '11111111-2222-4333-8444-555555555555';
const ADDED_AT = '2026-01-01T00:00:00.000Z';

async function freePort() {
  const s = http.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  await new Promise((done) => s.close(done));
  return port;
}

async function setup(t) {
  const port = await freePort();
  const record = { addedAt: ADDED_AT, requests: {}, pushes: [], data: { title: 'R', solved: { n1: 'Done' } } };
  const posts = [];
  const board = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method === 'POST') {
      posts.push([req.url, JSON.parse(body)]);
      Object.assign(record, JSON.parse(body));
    }
    const entry = (id, at) => ({ id, url: `http://localhost:${at}/`, relay: true });
    res.end(JSON.stringify(req.url.startsWith('/api/addons?') ? { session: [entry('other', port + 1)], project: [entry('a1', port)], global: [] } : { record }));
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
  const post = (route) => (body, headers = { 'Content-Type': 'application/json' }) => fetch(base + route, { method: 'POST', headers, body });
  return { ask: post('/unsettled'), drop: post('/dropped'), posts, record };
}

test('the board gets the number of notes and questions that wait for the user', async (t) => {
  const { ask } = await setup(t);
  const count = async (requests, data = null) => (await ask(JSON.stringify({ record: { data, requests, pushes: [] } }))).json();
  const note = (state = 'open') => ({ input: 'note', state, data: { title: 't' } });
  const question = { input: 'question', state: 'open', data: { title: 'q' } };
  assert.deepStrictEqual(await count({}), { count: 0 });
  assert.deepStrictEqual(await count({ n1: note(), n2: note('answered'), n3: note('withdrawn'), q1: question, old: { ...question, input: 'finding' } }), { count: 2 });
  assert.deepStrictEqual(await count({ n1: note(), n2: note(), q1: question }, { title: 'R', solved: { n1: 'Done', n2: '' } }), { count: 2 });
  assert.deepStrictEqual(await count({ n1: note(), n2: note(), q1: question }, { title: 'R', dropped: ['n1', 'q1'] }), { count: 1 });
});

test('a request that is not a record is refused', async (t) => {
  const { ask } = await setup(t);
  assert.strictEqual((await ask('{')).status, 400);
  assert.strictEqual((await ask('{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.strictEqual((await ask(JSON.stringify('x'.repeat(1024 * 1024)))).status, 413);
});

test('a drop goes into the record of this add-on, beside the data of the agent', async (t) => {
  const { drop, posts, record } = await setup(t);
  const send = async (more, headers) => (await drop(JSON.stringify({ session: SESSION, addedAt: ADDED_AT, ids: ['n2'], ...more }), headers)).status;
  assert.strictEqual(await send(), 200);
  assert.deepStrictEqual(posts.map(([url]) => url), [`/api/addons/a1/relay/${SESSION}`]);
  assert.deepStrictEqual(record.data, { title: 'R', solved: { n1: 'Done' }, dropped: ['n2'] });
  assert.strictEqual(await send({ ids: [] }), 200);
  assert.deepStrictEqual(record.data.dropped, []);
  assert.strictEqual(await send({ ids: [5] }), 400);
  assert.strictEqual(await send({ session: '../x' }), 400);
  assert.strictEqual(await send({ addedAt: 'another record' }), 404);
  assert.strictEqual(await send({}, { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' }), 403);
  assert.strictEqual(posts.length, 2);
});
