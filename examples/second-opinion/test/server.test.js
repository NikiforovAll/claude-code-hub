const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { spawn } = require('node:child_process');

async function freePort() {
  const s = http.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  await new Promise((done) => s.close(done));
  return port;
}

async function setup(t) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '../server.js')], { env: { ...process.env, PORT: String(port) } });
  t.after(async () => {
    child.kill();
    await once(child, 'exit');
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; !(await fetch(base).catch(() => null)); i++) {
    assert.ok(i < 100, 'the server did not start');
    await new Promise((done) => setTimeout(done, 50));
  }
  return (body, headers = { 'Content-Type': 'application/json' }) => fetch(`${base}/unsettled`, { method: 'POST', headers, body });
}

test('the board gets the number of notes and questions that wait for the user', async (t) => {
  const ask = await setup(t);
  const count = async (requests, data = null) => (await ask(JSON.stringify({ record: { data, requests, pushes: [] } }))).json();
  const note = (state = 'open') => ({ input: 'note', state, data: { title: 't' } });
  const question = { input: 'question', state: 'open', data: { title: 'q' } };
  assert.deepStrictEqual(await count({}), { count: 0 });
  assert.deepStrictEqual(await count({ n1: note(), n2: note('answered'), n3: note('withdrawn'), q1: question, old: { ...question, input: 'finding' } }), { count: 2 });
  assert.deepStrictEqual(await count({ n1: note(), n2: note(), q1: question }, { title: 'R', solved: { n1: 'Done', n2: '' } }), { count: 2 });
});

test('a request that is not a record is refused', async (t) => {
  const ask = await setup(t);
  assert.strictEqual((await ask('{')).status, 400);
  assert.strictEqual((await ask('{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.strictEqual((await ask(JSON.stringify('x'.repeat(1024 * 1024)))).status, 413);
});
