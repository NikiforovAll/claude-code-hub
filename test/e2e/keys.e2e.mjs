// Presses the key matrix in Chrome against a scratch hub with fixture apps, focus inside an app frame.
// CDP key events are trusted and carry any key/code/modifiers, so macOS and AltGr shapes run on any OS.
// They cannot set AltGraph or go through the OS layout; those cases stay on the manual checklist.
// Run by hand: npm run test:e2e (needs Chrome installed).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { chromium } from 'playwright-core';

const require = createRequire(import.meta.url);
const { MATRIX, ROW_SETS } = require('../helpers/hub-keys.js');
const { killChild } = require('../../lib/kill-child.js');
const { APPS } = require('../../lib/apps.js');

const ROOT = path.resolve(import.meta.dirname, '../..');
const FIXTURE = path.join(import.meta.dirname, 'fixture-app', 'server.js');
const IDS = Array.from({ length: MATRIX.apps }, (_, i) => `e2e${i + 1}`);
const CDP_MODS = { alt: 1, ctrl: 2, meta: 4, shift: 8 };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

// os.tmpdir() can be an 8.3 short path on Windows, which breaks path matching in the hub.
function scratchHubDir(appPorts) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hub-keys-e2e-'));
  for (const id of IDS) {
    const appDir = path.join(dir, id);
    fs.mkdirSync(appDir);
    fs.writeFileSync(path.join(appDir, 'hub-app.json'), JSON.stringify({ manifest: 1, id, name: id, run: { entry: 'server.js' } }));
    fs.writeFileSync(path.join(appDir, 'server.js'), `require(${JSON.stringify(FIXTURE)});\n`);
  }
  // e2e1 ships a plugin at 1.0.0 and the config dir has 0.9.0, so its row shows the ⚠.
  const e2e1 = path.join(dir, 'e2e1');
  fs.writeFileSync(path.join(e2e1, 'package.json'), JSON.stringify({ version: '2.0.0' }));
  const plugin = { marketplace: 'plugin', name: 'e2e', install: 'e2e --install' };
  fs.writeFileSync(
    path.join(e2e1, 'hub-app.json'),
    JSON.stringify({ manifest: 1, id: 'e2e1', name: 'e2e1', run: { entry: 'server.js' }, plugin }),
  );
  fs.mkdirSync(path.join(e2e1, 'plugin', '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(e2e1, 'plugin', '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '1.0.0' }));
  fs.writeFileSync(
    path.join(e2e1, 'plugin', '.claude-plugin', 'marketplace.json'),
    JSON.stringify({ name: 'e2e', plugins: [{ name: 'e2e', source: './' }] }),
  );
  fs.mkdirSync(path.join(dir, 'claude', 'plugins'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { 'e2e@e2e': [{ scope: 'user', version: '0.9.0' }] } }),
  );
  const apps = [
    ...IDS.map((id, i) => ({ id, path: id, port: appPorts[i] })),
    ...APPS.map(({ id }) => ({ id, enabled: false })),
  ];
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ apps }, null, 2));
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(dir, 'token'), `${token}\n`);
  return { dir, token };
}

async function waitFor(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

let hub;
let hubDir;
let browser;
let page;
let cdp;
let appPorts;
let hubUrl;
let log = '';

before(async () => {
  const hubPort = await freePort();
  appPorts = await Promise.all(IDS.map(freePort));
  const scratch = scratchHubDir(appPorts);
  hubDir = scratch.dir;
  // A piped stdin, with no --detached, stops the hub and its apps when this process dies, so Ctrl+C leaves nothing behind.
  hub = spawn(process.execPath, [path.join(ROOT, 'server.js'), '--hub-dir', hubDir, '--port', String(hubPort)], {
    cwd: ROOT,
    env: {
      ...process.env,
      CLAUDE_CONFIG_DIR: path.join(hubDir, 'claude'),
      CLAUDE_HUB_NO_ONBOARDING: '1',
      CLAUDE_HUB_NO_UPDATE_CHECK: '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  hub.stdout.on('data', (d) => (log += d));
  hub.stderr.on('data', (d) => (log += d));
  const base = `http://localhost:${hubPort}`;
  await waitFor(async () => {
    const r = await fetch(`${base}/api/config?token=${scratch.token}`);
    return r.ok && IDS.every((id) => log.includes(`[${id}] running at`));
  }, `the hub and its apps (log:\n${log})`);

  hubUrl = `${base}/?token=${scratch.token}`;
  browser = await chromium.launch({ channel: 'chrome' });
});

const PLATFORMS = { win: { platform: 'Win32', uaPlatform: 'Windows' }, mac: { platform: 'MacIntel', uaPlatform: 'macOS' } };

// The hub picks its keys from navigator.platform, so each platform gets its own page. keys stands
// in for config.json `keys` as /api/config carries it; lib/keymap.js has its own tests.
async function openHub(name, keys) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  if (keys) {
    await context.route('**/api/config', async (route) => {
      const response = await route.fetch();
      route.fulfill({ response, json: { ...(await response.json()), keys } });
    });
  }
  await context.addInitScript(({ platform, uaPlatform }) => {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => platform });
    Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({ platform: uaPlatform }) });
  }, PLATFORMS[name]);
  page = await context.newPage();
  await page.goto(hubUrl);
  await appsLive();
  cdp = await context.newCDPSession(page);
  return context;
}

after(async () => {
  await browser?.close();
  if (hub) await killChild(hub);
  if (hubDir) fs.rmSync(hubDir, { recursive: true, force: true });
});

const frameOf = (id) => page.frame({ url: (u) => u.port === String(appPorts[IDS.indexOf(id)]) });

async function appsLive() {
  for (const id of IDS) await waitFor(() => frameOf(id)?.evaluate(() => window.hub.status === 'live'), `${id} to connect`);
}

async function hubState() {
  return page.evaluate(() => ({
    active: activeApp,
    palette: palette.open ? palette.mode : settingsModal.open ? 'settings' : null,
  }));
}

async function press(row) {
  const modifiers = row.mods.reduce((m, k) => m | CDP_MODS[k], 0);
  const text = [...row.key].length === 1 ? row.key : undefined;
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: row.key, code: row.code, modifiers, text });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: row.key, code: row.code, modifiers });
  await page.waitForTimeout(50);
}

async function pressReload(row) {
  const dialogs = [];
  const onDialog = (d) => {
    dialogs.push(d.type());
    return d.accept();
  };
  page.on('dialog', onDialog);
  await page.evaluate(() => (window.beforeReload = true));
  await press(row);
  await waitFor(() => page.evaluate(() => !window.beforeReload), 'the hub to reload');
  await appsLive();
  page.off('dialog', onDialog);
  assert.deepEqual(dialogs, [], 'no close prompt');
}

async function focusApp(id) {
  await page.evaluate((app) => {
    if (palette.open) closePalette();
    if (settingsModal.open) closeSettings();
    switchTab(app);
  }, id);
  const frame = frameOf(id);
  await frame.evaluate(() => {
    const t = document.getElementById('text');
    t.value = '';
    window.lastKey = null;
    t.focus();
  });
  return frame;
}

const PALETTES = { 'hub.projectPicker': 'project', 'hub.configDirPicker': 'configDir', 'hub.appLauncher': 'app', 'hub.settings': 'settings' };
const MOVES = { 'hub.prevApp': 'e2e1', 'hub.nextApp': 'e2e3' };

const SUITES = ROW_SETS.flatMap((set) =>
  Object.keys(PLATFORMS).map((platform) => ({ ...set, platform, remapped: set.rows !== MATRIX.rows })),
);

for (const { platform, rows, keys, remapped } of SUITES) describe(`key matrix${remapped ? ', remapped,' : ''} in Chrome on ${platform}, focus in an app`, () => {
  let context;
  before(async () => {
    context = await openHub(platform, remapped ? keys : null);
  });
  after(() => context?.close());

  for (const row of rows.filter((r) => r.platform === platform)) {
    it(row.name, { todo: row.todo }, async () => {
      const start = row.expect === 'hub.appByNumber:2' ? 'e2e1' : 'e2e2';
      const frame = await focusApp(start);
      await frame.evaluate(() => {
        window.addEventListener('keydown', (e) => (window.lastKey = { key: e.key, prevented: e.defaultPrevented }), { once: true });
      });
      // CDP has no AltGraph modifier, so the app frame reports it for this press.
      await frame.evaluate((on) => {
        const proto = KeyboardEvent.prototype;
        window.realGetModifierState ??= proto.getModifierState;
        proto.getModifierState = on
          ? function (m) {
              return m === 'AltGraph' || window.realGetModifierState.call(this, m);
            }
          : window.realGetModifierState;
      }, row.altGraph === true);
      // The reload removes the app frame, so there is no lastKey to read.
      if (row.expect === 'hub.reload') return pressReload(row);
      await press(row);
      const kept = row.expect === 'text';
      assert.deepEqual(await frame.evaluate(() => window.lastKey), { key: row.key, prevented: !kept }, 'the press lands in the app');
      const state = await hubState();
      if (PALETTES[row.expect]) {
        assert.equal(state.palette, PALETTES[row.expect]);
        await press({ key: 'Escape', code: 'Escape', mods: [] });
        assert.equal((await hubState()).palette, null, 'Escape closes the palette');
      } else if (MOVES[row.expect]) {
        assert.equal(state.active, MOVES[row.expect]);
      } else if (row.expect.startsWith('hub.appByNumber:')) {
        assert.equal(state.active, `e2e${row.expect.split(':')[1]}`);
      } else {
        assert.deepEqual(state, { active: start, palette: null }, 'the hub does nothing');
      }
    });
  }
});

describe('app launcher', () => {
  const { version } = require('../../package.json');
  let context;
  before(async () => {
    context = await openHub('win');
    await page.evaluate(() => openPalette('app'));
    await waitFor(() => page.locator('#palette-list .ver').count(), 'the app versions');
  });
  after(() => context?.close());

  it('shows the hub version and its plugin in its footer', async () => {
    const hint = await page.locator('#palette-hint').textContent();
    assert.ok(hint.startsWith(`Hub ${version} · ⚠ plugin not installed · `), hint);
  });

  it("shows an app's version and a ⚠ for a plugin that is not the shipped version", async () => {
    const row = page.locator('#palette-list .palette-row', { hasText: 'e2e1' });
    assert.equal(await row.locator('.ver').textContent(), '2.0.0');
    const badge = row.locator('.plugin-warn');
    assert.equal(await badge.textContent(), '⚠ plugin 0.9.0');
    assert.match(await badge.getAttribute('title'), /e2e@e2e 0\.9\.0 is installed, this version ships 1\.0\.0\.\nClick to update the plugins\./);
    assert.equal(await page.locator('#palette-list .palette-row', { hasText: 'e2e2' }).locator('.ver, .plugin-warn').count(), 0);
  });

  it('opens the update window on a click and closes the palette', async () => {
    await page.locator('#palette-list .palette-row', { hasText: 'e2e1' }).locator('.plugin-warn').click();
    await waitFor(() => page.locator('#setup:not([hidden])').count(), 'the update window');
    assert.equal(await page.locator('#setup-title').textContent(), 'Updates');
    assert.equal(await page.locator('#palette').isHidden(), true);
  });
});

const addonRow = (id, more) => ({ ref: `ext:${id}`, group: 'registry', name: id, tagline: null, icon: null, place: 'pane', needs: [], state: 'none', open: null, sessions: 0, canSession: true, ...more });
const hubRow = (id, more) => ({ ref: `hub:${id}`, id, group: 'hub', name: id, tagline: null, kind: 'app', theme: false, skills: false, installed: false, waits: false, removable: false, ...more });

describe('add-on list of the launcher', () => {
  let context;
  before(async () => {
    context = await openHub('win');
    // The fixture hub has no Kanban, so the page gets its answers and its session here.
    await page.evaluate(({ rows, hub }) => {
      window.sent = [];
      published.set('session.changed', { from: 'e2e1', payload: { sessionId: 's-1', name: 'notes' } });
      const real = sendJson;
      sendJson = async (method, url, body) => {
        if (url === '/api/restart') return window.sent.push([method, url]);
        if (url.startsWith('/api/extensions')) {
          window.sent.push([method, url, body]);
          if (body?.shown || url.includes('confirm=1')) return {};
          const brings = { kind: 'app', code: ['a server the hub starts'], looks: [], skills: false, notes: [], source: 'github:o/notes', sha: 'abcdef0123' };
          const goes = { kind: 'app', code: ['a server the hub starts'], looks: [], copy: true };
          throw Object.assign(new Error('confirm'), { status: 409, data: { code: 'confirm', shown: 'x1', brings, goes, stays: { folder: null, otherDirs: false } } });
        }
        if (!url.startsWith('/api/addons')) return real(method, url, body);
        if (method === 'GET') return { addons: rows, hub, restart: ['old'], registry: 'ready', project: window.project };
        window.sent.push([method, url, body && [body.ref, body.scope, body.confirm, body.set, body.project]]);
        if (method === 'POST' && body.ref === 'ext:review' && !body.confirm.length)
          throw Object.assign(new Error('confirm'), { status: 409, data: { code: 'confirm', ask: ['first'], needs: [], run: 'node server.js', source: 'github:o/r' } });
        return { addon: null };
      };
    }, {
      rows: [addonRow('review'), addonRow('files', { state: 'session', open: 'a1', canSession: false, installed: true })],
      hub: [hubRow('notes'), hubRow('old', { installed: true, waits: true, removable: true })],
    });
  });
  beforeEach(async () => {
    await page.evaluate(() => {
      window.sent = [];
      openPalette('app');
    });
    await page.keyboard.type('+');
    await waitFor(() => page.locator('#palette-list .addon').count(), 'the add-ons');
  });
  after(() => context?.close());
  const sent = () => page.evaluate(() => window.sent);
  const step = () => page.locator('.addon-step').count();

  it('asks before a first install, Escape goes back, and Enter confirms', async () => {
    await page.keyboard.type('review');
    assert.equal(await page.locator('#palette-for').textContent(), 'for notes');
    await page.keyboard.press('Enter');
    await waitFor(step, 'the confirm step');
    assert.match(await page.locator('.addon-step').textContent(), /node server\.js.*Source: o\/r/);
    await page.keyboard.press('Escape');
    assert.equal(await step(), 0);
    assert.equal((await hubState()).palette, 'app');
    await page.keyboard.press('Enter');
    await waitFor(step, 'the confirm step again');
    await page.keyboard.press('Enter');
    await waitFor(async () => (await sent()).length === 3, 'the add');
    assert.deepEqual((await sent())[2][2], ['ext:review', 'session', ['first'], {}, undefined]);
  });

  it('adds to every session with Ctrl+Enter, in the list and in the confirm step', async () => {
    await page.keyboard.type('review');
    await page.keyboard.press('Control+Enter');
    await waitFor(step, 'the confirm step');
    await page.keyboard.press('Control+Enter');
    await waitFor(async () => (await sent()).length === 2, 'the add');
    assert.deepEqual((await sent()).map((s) => s[2][1]), ['global', 'global']);
  });

  it('adds to the project with Shift+Enter, names it, and says why when it cannot', async () => {
    await page.keyboard.type('review');
    const hint = () => page.locator('#palette-hint').textContent();
    const reload = (project) =>
      page.evaluate(async (p) => {
        window.project = p;
        const real = sendJson;
        sendJson = async (method, url, body) => {
          const data = await real(method, url, body);
          if (method === 'GET' && url.startsWith('/api/addons')) data.addons = data.addons.map((r) => ({ ...r, canProject: !!p }));
          return data;
        };
        await loadAddonList();
        sendJson = real;
      }, project);
    await page.keyboard.press('Shift+Enter');
    assert.match(await hint(), /Restart the hub/);
    await reload(null);
    assert.equal(await page.locator('#palette-for').textContent(), 'for notes · its project is not known');
    await page.keyboard.press('Shift+Enter');
    assert.match(await hint(), /does not know the project/);
    assert.deepEqual(await sent(), []);
    await reload({ path: 'C:/work/app', name: 'app' });
    assert.equal(await page.locator('#palette-for').textContent(), 'for notes in app');
    assert.match(await page.locator('.addon-btn[data-row-key="project"]').first().getAttribute('title'), /C:\/work\/app/);
    await page.keyboard.press('Shift+Enter');
    await waitFor(step, 'the confirm step');
    assert.match(await page.locator('.addon-step').textContent(), /C:\/work\/app/);
    await page.keyboard.press('Shift+Enter');
    await waitFor(async () => (await sent()).length === 2, 'the add');
    assert.deepEqual((await sent()).map((s) => [s[2][1], s[2][4]]), [['project', 'C:/work/app'], ['project', 'C:/work/app']]);
    await page.evaluate(() => {
      window.project = undefined;
    });
  });

  it('asks again when a move to the project becomes a move to every session', async () => {
    await page.evaluate(() => {
      window.realSend = sendJson;
      sendJson = async (method, url, body) => {
        if (method !== 'POST' || url !== '/api/addons') return window.realSend(method, url, body);
        window.sent.push([body.scope, body.confirm]);
        if (!body.confirm.includes('move')) throw Object.assign(new Error('confirm'), { status: 409, data: { code: 'confirm', ask: ['move'], needs: [], sessions: 2, projects: [] } });
        return { addon: null };
      };
      palette.addons.project = { path: 'C:/work/app', name: 'app' };
      addAddon(palette.addons.rows?.[0] ?? { ref: 'ext:review', name: 'review' }, 'project');
    });
    await waitFor(step, 'the move step');
    await page.keyboard.press('Control+Enter');
    await waitFor(async () => (await sent()).length === 2, 'the second question');
    await waitFor(step, 'the wider move step');
    await page.keyboard.press('Control+Enter');
    await waitFor(async () => (await sent()).length === 3, 'the add');
    assert.deepEqual(await sent(), [['project', []], ['global', []], ['global', ['move']]]);
    await page.evaluate(() => {
      sendJson = window.realSend;
    });
  });

  it('takes the shared entry off, not the one of the session', async () => {
    await page.evaluate(() => {
      palette.addons.project = { path: 'C:/work/app', name: 'app' };
      offShared({ ref: 'ext:both', name: 'both', state: 'project', open: 'a1', shared: 'a7', projects: ['C:/work/app'], sessions: 1 });
    });
    await waitFor(async () => (await sent()).length === 1, 'the removal');
    assert.match((await sent())[0][1], /\/api\/addons\/a7\?/);
  });

  it('removes with Delete at the end of the text only', async () => {
    await page.keyboard.type('files');
    await page.keyboard.press('Home');
    await page.keyboard.press('Delete');
    assert.deepEqual(await sent(), []);
    await page.keyboard.press('Escape');
    await page.evaluate(() => openPalette('app', '+files'));
    await page.keyboard.press('Delete');
    await waitFor(async () => (await sent()).length === 1, 'the removal');
    assert.deepEqual((await sent())[0].slice(0, 2), ['DELETE', '/api/addons/a1?session=s-1']);
  });

  it('installs a hub row after the confirm, and Ctrl+Enter does nothing there', async () => {
    assert.deepEqual(await page.locator('#palette-list .palette-head').allTextContents(), ['For this session', 'For the hub']);
    await page.keyboard.type('notes');
    await page.keyboard.press('Control+Enter');
    assert.deepEqual(await sent(), []);
    await page.keyboard.press('Enter');
    await waitFor(step, 'the confirm step');
    assert.match(await page.locator('.addon-step').textContent(), /a server the hub starts.*Source: o\/notes at abcdef0/);
    await page.keyboard.press('Enter');
    await waitFor(async () => (await sent()).length === 2, 'the install');
    assert.deepEqual((await sent()).map((s) => s[2].shown), [undefined, 'x1']);
  });

  it('removes a hub row with Delete, and an add-on for good with Shift+Delete, after the confirm', async () => {
    await page.keyboard.type('old');
    await page.keyboard.press('Delete');
    await waitFor(step, 'the confirm step');
    assert.match(await page.locator('.addon-step').textContent(), /This goes:.*the hub's copy of its files.*This stays:/);
    await page.keyboard.press('Enter');
    await waitFor(async () => (await sent()).length === 2, 'the removal');
    assert.deepEqual((await sent()).map((s) => s[1]), ['/api/extensions/old', '/api/extensions/old?confirm=1']);
    await page.evaluate(() => openPalette('app', '+files'));
    await waitFor(() => page.locator('#palette-list .addon').count(), 'the add-on');
    await page.keyboard.press('Shift+Delete');
    await waitFor(async () => (await sent()).length === 3, 'the uninstall request');
    assert.equal((await sent())[2][1], '/api/extensions/files');
  });

  it('says how many changes wait and restarts from the line, and shows no hub rows for add-ons only', async () => {
    assert.match(await page.locator('#palette-restart').textContent(), /One change waits/);
    await page.locator('#palette-restart-btn').click();
    await waitFor(async () => (await sent()).length === 1, 'the restart request');
    assert.deepEqual((await sent())[0], ['POST', '/api/restart']);
    await page.evaluate(() => openPalette('app', '+', true));
    await waitFor(() => page.locator('#palette-list .addon').count(), 'the add-ons');
    assert.deepEqual([await page.locator('#palette-list .addon').count(), await page.locator('#palette-restart').isHidden()], [2, true]);
  });
});

describe('blocks in the + list of the launcher', () => {
  const BLOCKS = { label: 'X blocks', badge: 'X', types: [{ type: 'x.browser', title: 'File browser' }, { type: 'x.log', title: 'Log' }] };
  let context;
  before(async () => {
    context = await openHub('win');
    await page.evaluate(({ rows, hub }) => {
      actions['session.open'] = { app: 'e2e1', mode: 'message', params: { session: 'string', addon: 'string?', block: 'string?', place: 'string?' } };
      const real = sendJson;
      sendJson = async (method, url, body) => {
        if (url === '/api/terminal/blocks') {
          window.asked++;
          return window.blocks();
        }
        if (!url.startsWith('/api/addons')) return real(method, url, body);
        window.added.push(method);
        return { addons: rows, hub, restart: [], registry: 'ready', project: null };
      };
      const post = postTo;
      postTo = (app, m) => (m.type === 'hub:action' ? window.opened.push([app, m.action, m.params]) : post(app, m));
    }, { rows: [addonRow('files'), addonRow('review')], hub: [hubRow('filer')] });
  });
  after(() => context?.close());

  const openList = async (blocks, { session = 's-1', addonsOnly = false } = {}) => {
    await page.evaluate(({ blocks, session, addonsOnly }) => {
      if (palette.open) closePalette();
      palette.addons = null;
      Object.assign(window, { asked: 0, added: [], opened: [] });
      window.blocks =
        blocks === 'fail' ? () => Promise.reject(new Error('down')) : blocks === 'late' ? () => new Promise((r) => (window.answer = r)) : () => Promise.resolve(blocks);
      published.set('session.changed', { from: 'e2e1', payload: session && { sessionId: session, name: 'notes' } });
      openPalette('app', addonsOnly ? '+' : '', addonsOnly);
    }, { blocks, session, addonsOnly });
    if (!addonsOnly) await page.keyboard.type('+');
    await waitFor(async () => (await names()).includes('files'), 'the add-ons');
  };
  const names = () => page.evaluate(() => palette.rows.map((r) => r.name));
  const heads = () => page.locator('#palette-list .palette-head').allTextContents();
  const selected = () => page.evaluate(() => palette.rows[palette.sel]?.name);
  const opened = () => page.evaluate(() => window.opened);
  const open = (place) => [['e2e1', 'session.open', { session: 's-1', block: 'x.browser', ...(place && { place }) }]];

  it('shows them between the two groups with their label and badge, after one request', async () => {
    await openList(BLOCKS);
    await waitFor(async () => (await names()).length === 5, 'the blocks');
    assert.deepEqual(await names(), ['files', 'review', 'File browser', 'Log', 'filer']);
    assert.deepEqual(await heads(), ['For this session', 'X blocks', 'For the hub']);
    assert.equal(await page.locator('.palette-row', { hasText: 'File browser' }).locator('.addon-kind').textContent(), 'X');
    await page.keyboard.type('file');
    assert.deepEqual(await names(), ['files', 'File browser', 'filer']);
    assert.equal(await page.evaluate(() => window.asked), 1);
  });

  it('opens a new one with Enter, beside the current tab with Shift+Enter, and by a click', async () => {
    for (const [act, place] of [
      [() => page.keyboard.press('Enter')],
      [() => page.keyboard.press('Shift+Enter'), 'beside'],
      [() => page.locator('.palette-row').first().click()],
      [() => page.locator('.palette-row').first().click({ modifiers: ['Control'] }), 'beside'],
    ]) {
      await openList(BLOCKS);
      await page.keyboard.type('browser');
      await waitFor(async () => (await selected()) === 'File browser', 'the block');
      assert.match(await page.locator('#palette-hint').textContent(), /^Enter open · Shift\+Enter open beside the current tab$/);
      await act();
      assert.deepEqual(await opened(), open(place));
      assert.equal((await hubState()).palette, null);
    }
  });

  it('does nothing for the keys that add, take off and uninstall', async () => {
    await openList(BLOCKS);
    await page.keyboard.type('browser');
    await waitFor(async () => (await selected()) === 'File browser', 'the block');
    for (const key of ['Control+Enter', 'Delete', 'Shift+Delete']) await page.keyboard.press(key);
    assert.deepEqual(await opened(), []);
    assert.deepEqual(await page.evaluate(() => window.added.filter((m) => m !== 'GET')), []);
    assert.equal((await hubState()).palette, 'app');
    assert.equal(await page.locator('.addon-step').count(), 0);
  });

  it('takes a late answer in and keeps the selected row', async () => {
    await openList('late');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.equal(await selected(), 'filer');
    await page.evaluate((b) => window.answer(b), BLOCKS);
    await waitFor(async () => (await names()).length === 5, 'the blocks');
    assert.equal(await selected(), 'filer');
  });

  it('has no group without blocks, when the request fails, and for add-ons only', async () => {
    for (const blocks of [{ label: '', badge: '', types: [] }, 'fail']) {
      await openList(blocks);
      await waitFor(() => page.evaluate(() => window.asked === 1), 'the request');
      await page.waitForTimeout(50);
      assert.deepEqual(await heads(), ['For this session', 'For the hub']);
    }
    await openList(BLOCKS, { addonsOnly: true });
    assert.deepEqual([await names(), await page.evaluate(() => window.asked)], [['files', 'review'], 0]);
  });

  it('does not ask with no session open, or for an app that cannot open them', async () => {
    await openList(BLOCKS, { session: null });
    assert.deepEqual([await heads(), await page.evaluate(() => window.asked)], [['For this session', 'For the hub'], 0]);
    await page.evaluate(() => delete actions['session.open'].params.block);
    await openList(BLOCKS);
    assert.deepEqual([await heads(), await page.evaluate(() => window.asked)], [['For this session', 'For the hub'], 0]);
  });
});

describe('desktop notifications', () => {
  it('notifies once per new wait while the hub is not in focus, and a click opens the session', async () => {
    const context = await openHub('win');
    try {
      const seen = await page.evaluate(async () => {
        apps.e2e1.publishes = ['attention.changed'];
        actions['session.open'] = { app: 'e2e1', mode: 'message', params: { session: 'string' } };
        const shown = [];
        const closed = [];
        window.Notification = class extends EventTarget {
          static permission = 'default';
          static requestPermission = async () => (Notification.permission = 'granted');
          constructor(title, { body, tag }) {
            super();
            this.tag = tag;
            shown.push(`${title}: ${body}`);
            window.lastNotice = this;
          }
          close() {
            closed.push(this.tag);
          }
        };
        let focus = false;
        document.hasFocus = () => focus;
        const wait = (...ids) =>
          onPublish('e2e1', {
            topic: 'attention.changed',
            payload: { blocked: ids.map((id) => ({ id, name: id, kind: 'permission' })) },
          });
        const take = () => [shown.splice(0), closed.splice(0)];
        const out = {};
        wait('old');
        wait('old', 'a');
        out.off = take();
        await setNotices('on');
        out.on = noticesOn();
        wait('old', 'a', 'b', 'c');
        wait('old', 'a', 'b', 'c');
        out.fresh = take();
        wait('old', 'a', 'c');
        out.answered = take();
        focus = true;
        wait('old', 'a', 'c', 'd');
        out.focused = take();
        focus = false;
        wait('old');
        wait('old', 'e');
        take();
        switchTab('e2e2');
        lastNotice.dispatchEvent(new Event('click'));
        out.clicked = [activeApp, take()[1]];
        attention.clear();
        wait('x');
        out.firstPayload = take();
        return out;
      });
      assert.deepEqual(seen, {
        off: [[], []],
        on: true,
        fresh: [['b: Waits for your permission', 'c: Waits for your permission'], []],
        answered: [[], ['attention-b']],
        focused: [[], []],
        clicked: ['e2e1', ['attention-e']],
        firstPayload: [[], []],
      });
    } finally {
      await context.close();
    }
  });
});

describe('window title', () => {
  it('names the open session or the app on screen, the config dir and the waiting count', async () => {
    const context = await openHub('win');
    try {
      const { seen, first, second } = await page.evaluate(() => {
        apps.e2e1.publishes = ['session.changed', 'attention.changed'];
        const seen = [];
        const publish = (topic, payload) => {
          onPublish('e2e1', { topic, payload });
          seen.push(document.title);
        };
        const s = { sessionId: 's-1', project: 'C:\\demo\\api', name: 'notes' };
        publish('session.changed', s);
        publish('session.changed', { ...s, name: null });
        publish('attention.changed', { blocked: [{ id: 's-2', name: 'x', kind: 'question' }] });
        publish('session.changed', { ...s, name: 'renamed' });
        applyTitle('C:/other/.claude-two');
        seen.push(document.title);
        applyTitle(defaultConfigDir);
        publish('attention.changed', { blocked: [] });
        publish('session.changed', null);
        publish('session.changed', s);
        publish('attention.changed', { blocked: [{ id: 's-2', name: 'x', kind: 'question' }] });
        const bar = () => ['name', 'detail', 'waiting'].map((k) => document.getElementById(`titlebar-${k}`).textContent);
        seen.push(bar().join('|'));
        switchTab('e2e2');
        seen.push(document.title, bar().join('|'));
        const first = apps.e2e1.name;
        return { seen, first, second: apps.e2e2.name };
      });
      assert.deepEqual(seen, [
        'notes · api',
        'Unnamed session · api',
        '(1) Unnamed session · api',
        '(1) renamed · api',
        '(1) renamed · api · two',
        'renamed · api',
        first,
        'notes · api',
        '(1) notes · api',
        'notes|api|1 waiting',
        `(1) ${second}`,
        `${second}||1 waiting`,
      ]);
    } finally {
      await context.close();
    }
  });
});

describe('the text settings', { timeout: 60000 }, () => {
  let context;

  before(async () => {
    context = await openHub('win');
    await page.evaluate(() => {
      const settings = [
        { key: 'name', type: 'text', label: 'Name', value: '' },
        { key: 'on', type: 'boolean', label: 'Switch', value: false },
      ];
      const real = sendJson;
      sendJson = async (method, url, body) => {
        if (!url.startsWith('/api/settings')) return real(method, url, body);
        if (url === '/api/settings/dir') return {};
        if (method === 'POST') window.posts.push(body.app.settings);
        if (body?.app.settings.name === 'bad') throw new Error('Name is wrong');
        for (const s of settings) s.value = body?.app.settings[s.key] ?? s.value;
        return structuredClone({ configDirSwitch: 'palette', keys: {}, mods: [], apps: [{ id: 'e2e1', name: 'One', state: 'tab', settings }] });
      };
      settingsModal.section = 'app:e2e1';
    });
  });
  beforeEach(() =>
    page.evaluate(() => {
      window.posts = [];
      return settingsModal.open || openSettings();
    }),
  );
  after(() => context?.close());
  const isOpen = () => page.evaluate(() => settingsModal.open);
  const reason = () => page.locator('#settings .set-error', { hasText: 'Name is wrong' }).count();
  const name = () => page.locator('#settings input[aria-label="Name"]');
  const saved = () => page.evaluate(() => settingsModal.data.apps[0].settings.map((s) => s.value));

  const refuse = async (key) => {
    await name().fill('bad');
    await page.keyboard.press(key);
    await waitFor(reason, 'the reason');
  };

  it('keep a value that is not valid in the field, with the reason', async () => {
    await refuse('Enter');
    assert.equal(await name().inputValue(), 'bad');
  });

  it('save on a click on another setting, and the click counts', async () => {
    await name().fill(' notes ');
    const box = await page.locator('#settings [role="radio"]', { hasText: 'On' }).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await waitFor(async () => (await saved())[0] === 'notes', 'the text to save');
    await page.mouse.up();
    await waitFor(async () => (await saved())[1], 'the switch to save');
    assert.deepEqual(await saved(), ['notes', true]);
  });

  it('show the reason on the first Escape, and close on the second', async () => {
    await refuse('Escape');
    assert.deepEqual([await isOpen(), await name().inputValue()], [true, 'bad']);
    assert.equal(await name().evaluate((el) => el === document.activeElement), true);
    await page.keyboard.press('Escape');
    assert.equal(await isOpen(), false);
    assert.equal((await saved())[0], 'notes');
  });

  it('stay open on the first Escape also when Enter already showed the reason', async () => {
    await refuse('Enter');
    await page.keyboard.press('Escape');
    assert.equal(await isOpen(), true);
    await page.keyboard.press('Escape');
    assert.equal(await isOpen(), false);
  });

  it('show the reason again for the same text after a good save', async () => {
    await refuse('Escape');
    await name().fill('good');
    await page.keyboard.press('Enter');
    await waitFor(async () => (await saved())[0] === 'good' && !(await reason()), 'the good text to save');
    await refuse('Escape');
    assert.equal(await isOpen(), true);
    await page.keyboard.press('Escape');
    assert.equal(await isOpen(), false);
  });

  it('save a correction made after the first Escape, and close on the next one', async () => {
    await refuse('Escape');
    await name().fill('fixed');
    await page.keyboard.press('Escape');
    await waitFor(async () => !(await isOpen()), 'the window to close');
    assert.equal((await saved())[0], 'fixed');
  });

  it('save a valid text when Escape closes the window, once', async () => {
    await name().fill(' last ');
    await page.keyboard.press('Escape');
    await waitFor(async () => !(await isOpen()), 'the window to close');
    await page.evaluate(() => settingsModal.saving);
    assert.deepEqual(await page.evaluate(() => window.posts), [{ name: 'last' }]);
    await page.evaluate(() => openSettings());
    assert.equal(await name().inputValue(), 'last');
    await name().focus();
    await page.keyboard.press('Escape');
    assert.equal(await isOpen(), false);
  });
});

describe('tab of each config dir', () => {
  let context;
  let first;
  let second;
  const press2 = () => press({ key: '2', code: 'Digit2', mods: ['alt'] });
  const press3 = () => press({ key: '3', code: 'Digit3', mods: ['alt'] });
  const goTo = async (dir) => {
    await page.evaluate((path) => commitConfigDir({ kind: 'dir', path }), dir);
    await waitFor(() => page.evaluate((path) => activeConfigDir === path, dir), `the switch to ${dir}`);
    return (await hubState()).active;
  };
  const visible = () =>
    page.evaluate(() => Object.keys(iframes).filter((id) => !iframes[id].classList.contains('hidden')));

  before(async () => {
    context = await openHub('win');
    first = await page.evaluate(() => activeConfigDir);
    fs.mkdirSync(path.join(hubDir, 'claude2'));
    await focusApp('e2e1');
    await press2();
    await page.evaluate((dir) => commitConfigDir({ kind: 'literal', path: dir }), path.join(hubDir, 'claude2'));
    second = await waitFor(() => page.evaluate((dir) => activeConfigDir !== dir && activeConfigDir, first), 'the second dir');
  });
  after(() => context?.close());

  it('keeps the tab on screen in a dir with no saved tab', async () => {
    assert.equal((await hubState()).active, 'e2e2');
  });

  it('gives each dir its own tab', async () => {
    await waitFor(() => page.evaluate(() => liveApps.has(activeApp)), 'the app of the second dir to connect');
    await press3();
    assert.equal((await hubState()).active, 'e2e3');
    assert.equal(await goTo(first), 'e2e2');
    assert.deepEqual(await visible(), ['e2e2']);
    assert.equal(await goTo(second), 'e2e3');
    assert.deepEqual(await visible(), ['e2e3']);
  });

  it('opens the tab of its dir after a reload', async () => {
    await goTo(first);
    await page.reload();
    await waitFor(() => page.evaluate(() => activeApp), 'the hub to load');
    assert.equal((await hubState()).active, 'e2e2');
    assert.equal(await goTo(second), 'e2e3');
  });
});
