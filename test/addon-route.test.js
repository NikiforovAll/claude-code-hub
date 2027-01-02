'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { after, before, it } = require('node:test');
const { HUB_ROOT } = require('../lib/apps');

const SESSION = '11111111-1111-4111-8111-111111111111';
const ROOT = { key: 'root', type: 'folder', label: 'Notes', required: true };
const FOLDER = path.resolve('/work/a b & c');
const TOKEN = 'a'.repeat(64);

// A stand-in for Kanban: its CLI and its board write each call to calls.jsonl.
const KANBAN = `
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const record = (call) => fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify(call) + '\\n');
if (process.argv[2] === 'addon') {
  record({ args: process.argv.slice(3), session: process.env.CLAUDE_CODE_SESSION_ID ?? process.env.PREVIEW_SESSION ?? null });
  process.exit();
}
const row = { id: 'a7', key: null, url: 'http://localhost:9/', title: 'Notes', place: 'rail', needs: [${JSON.stringify(ROOT)}], global: null, here: null, sessions: 0 };
const blocks = { label: 'X blocks', badge: 'X', types: [{ type: 'x.files', title: 'Files' }] };
const server = http.createServer(async (req, res) => {
  if (req.url === '/blocks') {
    const mode = fs.readFileSync(path.join(__dirname, 'blocks-mode'), 'utf8');
    if (mode === 'hang') return;
    res.statusCode = mode === 'missing' ? 404 : 200;
    return res.end(JSON.stringify(blocks));
  }
  let body = '';
  for await (const part of req) body += part;
  if (req.method === 'POST') record({ url: req.url, body: JSON.parse(body) });
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.method === 'POST' ? { addon: { id: 'a8' } } : { addons: [row], project: null }));
});
server.listen(process.env.PORT, '127.0.0.1', () => console.log('running at http://localhost:' + server.address().port));
`;

let dir;
let hub;
let base;
let log = '';

const writeJson = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
};

async function freePort() {
  const s = net.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  s.close();
  await once(s, 'close');
  return port;
}

async function add(body) {
  const res = await fetch(`${base}/api/addons`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `hub_token=${TOKEN}` },
    body: JSON.stringify({ scope: 'session', session: SESSION, ...body }),
  });
  return { status: res.status, body: await res.json() };
}

const lastCall = () => JSON.parse(fs.readFileSync(path.join(dir, 'kanban', 'calls.jsonl'), 'utf8').trim().split('\n').pop());

before(async () => {
  dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hub-addon-route-'));
  writeJson(path.join(dir, 'kanban', 'hub-app.json'), { manifest: 1, id: 'kanban', name: 'Kanban', run: { entry: 'server.js' }, provides: { terminal: { liveWork: '/api/terminals', blocks: '/blocks' } } });
  writeJson(path.join(dir, 'kanban', 'package.json'), { name: 'claude-code-kanban', bin: 'server.js' });
  fs.writeFileSync(path.join(dir, 'kanban', 'server.js'), KANBAN);
  writeJson(path.join(dir, 'ext', 'notes', 'addon.json'), { kind: 'addon', id: 'notes', title: 'Notes', icon: 'N', url: 'http://localhost:9/?r={root}', settings: [ROOT] });
  writeJson(path.join(dir, 'registry.json'), []);
  fs.mkdirSync(path.join(dir, 'claude'));
  const [port, kanbanPort] = [await freePort(), await freePort()];
  const off = ['marketplace', 'cost', 'memory'].map((id) => ({ id, enabled: false }));
  writeJson(path.join(dir, 'config.json'), { apps: [{ id: 'kanban', path: 'kanban', port: kanbanPort }, ...off], extFolders: [path.join(dir, 'ext')] });
  fs.writeFileSync(path.join(dir, 'token'), `${TOKEN}\n`);
  hub = spawn(process.execPath, [path.join(HUB_ROOT, 'server.js'), '--hub-dir', dir, '--port', String(port)], {
    env: {
      ...process.env,
      CLAUDE_CONFIG_DIR: path.join(dir, 'claude'),
      CLAUDE_HUB_NO_ONBOARDING: '1',
      CLAUDE_HUB_NO_UPDATE_CHECK: '1',
      CLAUDE_HUB_REGISTRY: path.join(dir, 'registry.json'),
      CLAUDE_CODE_SESSION_ID: SESSION,
      PREVIEW_SESSION: SESSION,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  base = `http://localhost:${port}`;
  await new Promise((resolve, reject) => {
    const read = (d) => {
      log += d;
      if (log.includes('[kanban] running at')) resolve();
    };
    hub.stdout.on('data', read);
    hub.stderr.on('data', read);
    hub.once('exit', () => reject(new Error(log)));
    setTimeout(() => reject(new Error(`the hub did not start\n${log}`)), 20_000).unref();
  });
});

after(async () => {
  if (hub?.exitCode === null) {
    const gone = once(hub, 'exit');
    hub.stdin.end();
    await gone;
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it('POST /api/addons passes the values of the `+` list on to the board', async () => {
  const asked = await add({ ref: 'board:a7' });
  assert.deepEqual([asked.status, asked.body.ask], [409, ['values']], log);
  const { status, body } = await add({ ref: 'board:a7', confirm: ['values'], set: { root: FOLDER } });
  assert.deepEqual([status, body], [200, { addon: 'a8' }]);
  assert.deepEqual(lastCall(), { url: '/api/hub/addons/a7/copy', body: { scope: SESSION, set: { root: FOLDER }, fromSessions: false } });
});

it("POST /api/addons passes them on to an install, as the user's and not a session's", async () => {
  const asked = await add({ ref: 'ext:notes' });
  assert.deepEqual([asked.status, asked.body.ask], [409, ['first', 'values']], log);
  const { status, body } = await add({ ref: 'ext:notes', confirm: ['first', 'values'], shown: asked.body.shown, set: { root: FOLDER } });
  assert.equal(status, 200, `${JSON.stringify(body)}\n${log}`);
  const { args, session } = lastCall();
  assert.equal(session, null);
  assert.equal(args[args.indexOf('--set') + 1], `root=${FOLDER}`);
  assert.equal(args[args.indexOf('--session') + 1], SESSION);
});

it('GET /api/terminal/blocks passes the blocks of the terminal app on, and has none when it fails or hangs', async () => {
  const ask = async (mode) => {
    fs.writeFileSync(path.join(dir, 'kanban', 'blocks-mode'), mode);
    const res = await fetch(`${base}/api/terminal/blocks`, { headers: { cookie: `hub_token=${TOKEN}` } });
    return { status: res.status, body: await res.json() };
  };
  const none = { status: 200, body: { label: '', badge: '', types: [] } };
  assert.deepEqual(await ask('on'), { status: 200, body: { label: 'X blocks', badge: 'X', types: [{ type: 'x.files', title: 'Files' }] } });
  assert.deepEqual(await ask('missing'), none);
  assert.deepEqual(await ask('hang'), none);
});
