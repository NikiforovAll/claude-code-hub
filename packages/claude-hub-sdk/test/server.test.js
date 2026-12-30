const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const FIXTURE = path.join(__dirname, 'fixtures', 'app.js');
const CLIENT_SRC = path.join(__dirname, '..', 'src', 'client.js');
const KEYS_SRC = path.join(__dirname, '..', 'src', 'keys.js');
const MODS_SRC = path.join(__dirname, '..', 'src', 'mods.js');
const MOTION_SRC = path.join(__dirname, '..', 'src', 'motion.js');

let child;
afterEach(() => child?.kill());

async function start(env = {}) {
  child = fork(FIXTURE, { env: { ...process.env, CLAUDE_HUB: '', HUB_URL: '', ...env } });
  const { port } = await new Promise((resolve) => child.once('message', resolve));
  return `http://127.0.0.1:${port}`;
}

const next = (type) =>
  new Promise((resolve) => {
    const on = (m) => {
      if (m?.type !== type) return;
      child.off('message', on);
      resolve(m);
    };
    child.on('message', on);
  });

describe('server mount', () => {
  it('answers a hub ping over IPC with its id', async () => {
    await start();
    const pong = next('hub:pong');
    child.send({ type: 'hub:ping', id: 7 });
    assert.deepEqual(await pong, { type: 'hub:pong', id: 7 });
  });

  it('answers a stats request over IPC with its memory and CPU', async () => {
    await start();
    const stats = next('hub:stats');
    child.send({ type: 'hub:stats', id: 3 });
    const m = await stats;
    assert.equal(m.id, 3);
    assert.ok(m.rss > 0);
    assert.ok(Number.isInteger(m.cpu) && m.cpu >= 0);
  });

  it('exits when the hub channel closes', async () => {
    await start();
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.disconnect();
    assert.equal(await exited, 0);
  });

  it('reports the hub from the env on /hub-config', async () => {
    const url = await start({ CLAUDE_HUB: '1', HUB_URL: 'http://localhost:3540' });
    const body = await (await fetch(`${url}/hub-config`)).json();
    assert.deepEqual(body, { enabled: true, url: 'http://localhost:3540' });
  });

  it('reports no hub when the env is empty', async () => {
    const url = await start();
    const body = await (await fetch(`${url}/hub-config`)).json();
    assert.deepEqual(body, { enabled: false, url: null });
  });

  it("serves the hub's client over the app's own file", async () => {
    const url = await start();
    const body = await (await fetch(`${url}/vendor/claude-hub-sdk.js`)).text();
    assert.equal(body, [KEYS_SRC, MODS_SRC, MOTION_SRC, CLIENT_SRC].map((f) => fs.readFileSync(f, 'utf8')).join('\n'));
  });

  // HUB_MODS comes from the hub's own appModEnv, so a change on either side of the contract fails here.
  it('serves the listed mod files and puts the mod list ahead of the client', async () => {
    const { appModEnv } = require('../../../lib/mods');
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sdk-mod-'));
    fs.writeFileSync(path.join(root, 'a.css'), 'body{color:red}');
    fs.writeFileSync(path.join(root, 'b.js'), 'void 0');
    fs.writeFileSync(path.join(root, 'secret.txt'), 'no');
    const mods = [
      { id: 'xmas', root, version: 'v1', targets: { kanban: { css: ['a.css'], js: ['b.js'] } } },
      { id: 'other', root, version: 'v2', targets: { cost: { css: ['a.css'] } } },
    ];
    assert.equal(appModEnv(mods, 'memory'), null);
    try {
      const url = await start({ HUB_MODS: appModEnv(mods, 'kanban') });
      const body = await (await fetch(`${url}/vendor/claude-hub-sdk.js`)).text();
      const assets = {
        mods: [{ id: 'xmas', version: 'v1' }],
        css: ['/mods/xmas/a.css?v=v1'],
        js: ['/mods/xmas/b.js?v=v1'],
      };
      assert.ok(body.startsWith(`self.ClaudeHubMods = ${JSON.stringify(assets)};\n`));
      const css = await fetch(`${url}/mods/xmas/a.css?v=v1`);
      assert.equal(await css.text(), 'body{color:red}');
      assert.match(css.headers.get('cache-control'), /immutable/);
      for (const p of ['/mods/xmas/secret.txt', '/mods/other/a.css']) {
        assert.equal((await fetch(`${url}${p}`)).status, 404, p);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('puts new setting values from the hub into the next page it serves', async () => {
    const { appModEnv } = require('../../../lib/mods');
    const mods = [{ id: 'xmas', root: '.', version: 'v1', targets: { kanban: { css: ['a.css'] } } }];
    const url = await start({ HUB_MODS: appModEnv(mods, 'kanban', { xmas: { snow: true } }) });
    const head = async () => (await (await fetch(`${url}/vendor/claude-hub-sdk.js`)).text()).split('\n')[0];
    assert.match(await head(), /"settings":\{"xmas":\{"snow":true\}\}/);
    child.send({ type: 'hub:modSettings', settings: { xmas: { snow: false } } });
    const pong = next('hub:pong');
    child.send({ type: 'hub:ping', id: 1 });
    await pong;
    assert.match(await head(), /"settings":\{"xmas":\{"snow":false\}\}/);
  });

  it('serves a client that runs as one classic script', async () => {
    const url = await start();
    const body = await (await fetch(`${url}/vendor/claude-hub-sdk.js`)).text();
    const context = { document: {} };
    context.window = context.top = context;
    require('node:vm').runInNewContext(body, context);
    assert.equal(typeof context.ClaudeHub?.connect, 'function');
    assert.equal(context.ClaudeHub.comboOf({ key: 'π', code: 'KeyP', ctrlKey: true, altKey: true }), 'ctrl+alt+p');
  });
});
