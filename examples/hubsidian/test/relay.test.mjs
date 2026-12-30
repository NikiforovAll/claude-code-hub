import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { removalOf } from '../app/threads.mjs';

const SESSION = '11111111-2222-4333-8444-555555555555';
const ADDED_AT = 1767225600000;

async function freePort() {
  const s = http.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  await new Promise((done) => s.close(done));
  return port;
}

async function setup(t) {
  const port = await freePort();
  const record = { rev: 1, addedAt: ADDED_AT, requests: {}, pushes: [], data: null };
  const posts = [];
  const updates = [];
  let refusal = 0;
  const board = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method === 'POST') {
      posts.push(req.url);
      if (refusal) {
        res.writeHead(refusal).end('{}');
        refusal = 0;
        return;
      }
      updates.push(JSON.parse(body));
      record.data = updates.at(-1).data;
      record.rev++;
    }
    const entry = (id, at) => ({ id, url: `http://localhost:${at}/?project=&vault=`, relay: true });
    res.end(JSON.stringify(req.url.startsWith('/api/addons?') ? { session: [entry('other', port + 1)], project: [entry('a1', port)], global: [] } : { record }));
  });
  board.listen(0, '127.0.0.1');
  await once(board, 'listening');
  const child = spawn(process.execPath, ['server.mjs'], { cwd: path.dirname(import.meta.dirname), env: { ...process.env, PORT: String(port), CCK_URL: `http://127.0.0.1:${board.address().port}` } });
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
  const send = (route, more, headers) => fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof more === 'string' ? more : JSON.stringify({ session: SESSION, addedAt: ADDED_AT, ids: ['c1'], ...more }) });
  const resolve = (more, headers) => send('resolved', typeof more === 'string' ? more : { resolved: true, ...more }, headers);
  const remove = (more, headers) => send('deleted', more, headers);
  const drafts = (more, headers) => send('drafts', more, headers);
  return { base, resolve, remove, drafts, posts, record, updates, refuse: (status) => (refusal = status) };
}

test('resolved comments go into the record of this add-on, and can be reopened', async (t) => {
  const { resolve, posts, record, updates, refuse } = await setup(t);
  assert.deepEqual(await (await resolve({})).json(), { resolved: ['c1'], deleted: [], drafts: [] });
  assert.deepEqual(posts, [`/api/addons/a1/relay/${SESSION}`]);
  await Promise.all([['c2', 'c3'], ['c4']].map((ids) => resolve({ ids })));
  assert.deepEqual(record.data.resolved.toSorted(), ['c1', 'c2', 'c3', 'c4']);
  refuse(409);
  await resolve({ ids: ['c1', 'c3'], resolved: false });
  assert.equal(updates.at(-1).rev, record.rev - 1);
  assert.deepEqual(record.data.resolved.toSorted(), ['c2', 'c4']);
});

test('only resolved comments can be deleted, and a record that changed is read again', async (t) => {
  const { resolve, remove, record, updates, refuse } = await setup(t);
  assert.equal((await remove({})).status, 409);
  await resolve({ ids: ['c1', 'c2'] });
  refuse(409);
  assert.deepEqual(await (await remove({})).json(), { resolved: ['c2'], deleted: ['c1'], drafts: [] });
  assert.deepEqual([updates.at(-1).rev, updates.at(-1).remove], [record.rev - 1, { requests: [], items: [] }]);
  refuse(400);
  assert.equal((await remove({ ids: ['c2'] })).status, 502);
  assert.deepEqual(record.data, { resolved: ['c2'], deleted: ['c1'], drafts: [] });
});

test('the ids of the unsent comments go into the record without the other lists changing, and wake nobody', async (t) => {
  const { resolve, drafts, record, updates } = await setup(t);
  await resolve({});
  assert.deepEqual(await (await drafts({ ids: ['d1', 'd2'] })).json(), { resolved: ['c1'], deleted: [], drafts: ['d1', 'd2'] });
  assert.deepEqual(Object.keys(updates.at(-1)).toSorted(), ['data', 'rev']);
  await resolve({ ids: ['c2'] });
  assert.deepEqual(record.data, { resolved: ['c1', 'c2'], deleted: [], drafts: ['d1', 'd2'] });
  assert.equal((await drafts({ ids: [] })).status, 200);
  assert.deepEqual(record.data.drafts, []);
});

test('a delete takes the comment, its results, and a push with nothing else', () => {
  const vault = { action: 'vault', data: { path: 'v' } };
  const comment = (id) => ({ action: 'comment', data: { id } });
  const answer = (request, id) => ({ action: 'answer', request, data: { comment: id } });
  const requests = { r1: { data: { comment: 'c1' } }, r2: { data: { comment: 'c2' } }, r3: { data: { comment: 'c1' } } };
  const pushes = [
    { id: 'p1', items: [vault, comment('c1'), comment('c2')] },
    { id: 'p2', items: [vault, answer('r1', 'c1')] },
    { id: 'p3', items: [vault, answer('r2', 'c2')] },
    { id: 'p4', items: [vault, comment('c1')] },
  ];
  assert.deepEqual(removalOf({ requests, pushes }, new Set(['c1'])), {
    requests: ['r1', 'r3'],
    items: [{ push: 'p1', item: 1 }, { push: 'p2', item: 0 }, { push: 'p4', item: 0 }, { push: 'p4', item: 1 }],
  });
});

test('only the page can change the lists, and only in its own record', async (t) => {
  const { base, resolve, remove, drafts, posts } = await setup(t);
  for (const send of [resolve, remove, drafts]) {
    const status = async (...args) => (await send(...args)).status;
    assert.equal(await status({}, { 'Sec-Fetch-Site': 'cross-site' }), 403);
    assert.equal(await status({}, { 'Sec-Fetch-Site': 'same-site' }), 403);
    assert.equal(await status({}, { Origin: 'http://localhost:1' }), 403);
    assert.equal(await status({}, { 'Content-Type': 'text/plain' }), 415);
    assert.equal(await status('{'), 400);
    assert.equal(await status('x'.repeat(90_000)), 413);
    assert.equal(await status({ session: '../x' }), 400);
    for (const ids of [5, [5], [''], ['x'.repeat(65)], Array(1001).fill('c')]) assert.equal(await status({ ids }), 400);
    assert.equal(await status({ addedAt: 1 }), 404);
  }
  for (const send of [resolve, remove]) assert.equal((await send({ ids: [] })).status, 400);
  assert.equal((await resolve({ resolved: 'yes' })).status, 400);
  for (const route of ['resolved', 'deleted', 'drafts']) assert.equal((await fetch(`${base}/api/${route}`)).status, 405);
  assert.deepEqual(posts, []);
});

test('the board gets the number of comments that need the user', async (t) => {
  const { base } = await setup(t);
  const ask = (body, headers = { 'Content-Type': 'application/json' }) => fetch(`${base}/api/unsettled`, { method: 'POST', headers, body });
  const reply = (comment) => ({ input: 'result', state: 'open', data: { comment, state: 'reply', text: 'x'.repeat(5000) } });
  const record = { addedAt: ADDED_AT, pushes: [], requests: { r1: reply('c1'), r2: reply('c2') }, data: { resolved: ['c2'] } };
  assert.deepEqual(await (await ask(JSON.stringify({ sessionId: SESSION, record }))).json(), { count: 1 });
  assert.deepEqual(await (await ask(JSON.stringify({ sessionId: SESSION, record: { ...record, data: null } }))).json(), { count: 2 });
  assert.deepEqual(await (await ask(JSON.stringify({ sessionId: SESSION, record: { ...record, data: { drafts: ['c1', 'new'] } } }))).json(), { count: 3 });
  assert.equal((await ask('{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await ask('x'.repeat(1024 * 1024 + 1))).status, 413);
  assert.equal((await fetch(`${base}/api/unsettled`)).status, 405);
});
