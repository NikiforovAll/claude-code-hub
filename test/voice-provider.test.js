'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { afterEach, describe, it } = require('node:test');
const { APPS, HUB_ROOT } = require('../lib/apps');

const TOKEN = 'b'.repeat(64);
const APP = `
const http = require('node:http');
const server = http.createServer((_req, res) => res.end('ok'));
server.listen(process.env.PORT, '127.0.0.1', () => console.log('running at http://localhost:' + server.address().port));
`;

let dir;
let hub;
let base;
let log;

const configFile = () => path.join(dir, 'config.json');
const savedVoice = () => JSON.parse(fs.readFileSync(configFile(), 'utf8')).voice;

async function freePort() {
  const s = net.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  s.close();
  await once(s, 'close');
  return port;
}

// hex: whether the hub finds Hex. The CLI path is this node, so nothing of the user's Hex runs.
async function startHub(voice, { hex = false } = {}) {
  dir ??= fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hub-voice-'));
  for (const d of ['one', 'claude', 'no-hex']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, 'one', 'hub-app.json'), JSON.stringify({ manifest: 1, id: 'one', name: 'One', run: { entry: 'server.js' } }));
  fs.writeFileSync(path.join(dir, 'one', 'server.js'), APP);
  const off = APPS.map(({ id }) => ({ id, enabled: false }));
  const apps = [{ id: 'one', path: 'one', port: await freePort() }, ...off];
  fs.writeFileSync(configFile(), JSON.stringify({ apps, voice }));
  fs.writeFileSync(path.join(dir, 'token'), `${TOKEN}\n`);
  const port = await freePort();
  base = `http://localhost:${port}`;
  log = '';
  const { HEX_EXE, ...env } = process.env;
  hub = spawn(process.execPath, [path.join(HUB_ROOT, 'server.js'), '--hub-dir', dir, '--port', String(port)], {
    env: {
      ...env,
      ...(hex && { HEX_EXE: process.execPath }),
      HEX_APPLICATION_SUPPORT_DIR: path.join(dir, 'no-hex'),
      CLAUDE_CONFIG_DIR: path.join(dir, 'claude'),
      CLAUDE_HUB_NO_ONBOARDING: '1',
      CLAUDE_HUB_NO_UPDATE_CHECK: '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const read = (d) => {
      log += d;
      if (log.includes('[one] running at')) resolve();
    };
    hub.stdout.on('data', read);
    hub.stderr.on('data', read);
    hub.once('exit', () => reject(new Error(log)));
    setTimeout(() => reject(new Error(`the hub did not start\n${log}`)), 20_000).unref();
  });
}

async function stopHub() {
  if (hub?.exitCode === null) {
    const gone = once(hub, 'exit');
    hub.stdin.end();
    await gone;
  }
  hub = null;
}

async function call(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', cookie: `hub_token=${TOKEN}` },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

// The voice events of one window's stream, as they come.
async function openWindow() {
  const { body } = await call('GET', '/api/config');
  const res = await fetch(`${base}/api/events?dir=${encodeURIComponent(body.activeConfigDir)}`, { headers: { cookie: `hub_token=${TOKEN}` } });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  return {
    async next() {
      for (;;) {
        const m = /event: voice\ndata: (.*)\n\n/.exec(text);
        if (m) {
          text = text.slice(m.index + m[0].length);
          return JSON.parse(m[1]);
        }
        const { value, done } = await reader.read();
        if (done) throw new Error('the stream ended');
        text += value;
      }
    },
    close: () => reader.cancel(),
  };
}

describe('the speech to text setting of a running hub', () => {
  afterEach(async () => {
    await stopHub();
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    dir = null;
  });

  it('saves once what an older config used, Hex when it is installed', async () => {
    await startHub({ enabled: true, taskTitleModel: 'haiku' }, { hex: true });
    assert.deepEqual(savedVoice(), { enabled: true, taskTitleModel: 'haiku', provider: 'hex' });
    const { voice } = (await call('GET', '/api/config')).body;
    assert.deepEqual([voice.provider, voice.hexInstalled], ['hex', true]);
    await stopHub();
    await startHub(savedVoice());
    assert.equal(savedVoice().provider, 'hex');
    const { status, body } = await call('POST', '/api/voice/start');
    assert.deepEqual([status, body.ok], [502, false]);
    assert.match(body.error, /^Hex is not installed/);
    assert.equal((await call('GET', '/api/settings')).body.voice.provider, 'hex');
  });

  it('applies a choice at once in every window, and refuses any other value', async () => {
    await startHub({ enabled: true, provider: 'auto' });
    assert.equal(savedVoice().provider, 'browser');
    const windows = [await openWindow(), await openWindow()];
    for (const w of windows) assert.equal((await w.next()).provider, 'browser');
    const refused = await call('POST', '/api/settings', { voice: { provider: 'auto' } });
    assert.deepEqual([refused.status, savedVoice().provider], [400, 'browser']);
    const saved = await call('POST', '/api/settings', { voice: { provider: 'hex' } });
    assert.deepEqual(saved.body.voice, { provider: 'hex', hexInstalled: false });
    for (const w of windows) assert.deepEqual(await w.next(), { provider: 'hex', hexInstalled: false });
    assert.deepEqual(savedVoice(), { enabled: true, provider: 'hex' });
    assert.match((await call('POST', '/api/voice/start')).body.error, /^Hex is not installed/);
    for (const w of windows) await w.close();
  });

  it('has no setting with voice off, and saves nothing', async () => {
    await startHub({ enabled: false });
    assert.deepEqual(savedVoice(), { enabled: false });
    assert.equal((await call('GET', '/api/settings')).body.voice, null);
    assert.equal((await call('POST', '/api/settings', { voice: { provider: 'hex' } })).status, 409);
  });
});
