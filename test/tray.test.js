'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  runTrayCommand,
  canAutostart,
  autostartState,
  setAutostart,
  temporaryInstall,
  runValue,
  launchAgentLabel,
  launchAgentPlist,
  appConfig,
} = require('../lib/tray');

// Windows with a Map in place of the Run key, and a tray that writes its pid file when it starts.
function fakeWindows(t, { trayStarts = true, fail = {} } = {}) {
  const hubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-tray-'));
  t.after(() => fs.rmSync(hubDir, { recursive: true, force: true }));
  const runKey = new Map();
  const launched = [];
  const run = async (command, args) => {
    const what = command === 'reg' ? args[0] : command;
    if (fail[what]) throw Object.assign(new Error(`Command failed: ${what}`), { stderr: fail[what] });
    if (command === 'tasklist') return { stdout: launched.length ? '"powershell.exe","42"' : 'INFO: none' };
    if (command === 'where') return { stdout: '' };
    assert.strictEqual(command, 'reg');
    assert.match(args[1], /^HKCU\\.*\\Run$/);
    const name = args[args.indexOf('/v') + 1];
    if (what === 'add') runKey.set(name, args[args.indexOf('/d') + 1]);
    else if (!runKey.has(name)) throw Object.assign(new Error('not found'), { code: 1 });
    else if (what === 'delete') runKey.delete(name);
    return { stdout: '' };
  };
  const launch = async (command, args) => {
    launched.push([command, ...args]);
    if (trayStarts) fs.writeFileSync(path.join(hubDir, 'tray.pid'), '42');
  };
  const opts = { hubDir, port: 4000, defaultPort: 3540, platform: 'win32', root: '/opt/hub', startMs: 0, system: { run, launch } };
  const trayConfig = () => JSON.parse(fs.readFileSync(path.join(hubDir, 'tray', 'config.json'), 'utf8'));
  return { opts, hubDir, runKey, launched, trayConfig, name: runValue(hubDir) };
}

test('tray flags fail outside Windows and macOS', async (t) => {
  const errors = [];
  t.mock.method(console, 'error', (msg) => errors.push(msg));
  for (const flag of ['--tray', '--autostart', '--no-autostart', '--tray-status']) {
    assert.strictEqual(await runTrayCommand({ flag, hubDir: 'unused', port: 3540, platform: 'linux' }), false);
  }
  assert.strictEqual(errors.length, 4);
  assert.match(errors[0], /only on Windows and macOS/);
});

test('the tray looks up the app by name on the default port, or by --app-id on the hub port', () => {
  assert.deepStrictEqual(appConfig({ port: 4000, defaultPort: 3540 }), { name: 'Claude Code Hub', port: 3540 });
  assert.deepStrictEqual(appConfig({ appId: 'abc', port: 4000, defaultPort: 3540 }), { id: 'abc', port: 4000 });
});

test('each hub dir gets its own Run value and launch agent', () => {
  assert.match(runValue('/home/a/.claude-hub'), /^ClaudeCodeHub-[0-9a-f]{8}$/);
  assert.notStrictEqual(runValue('/home/a/.claude-hub'), runValue('/home/a/test-hub'));
  assert.match(launchAgentLabel('/home/a/.claude-hub'), /^com\.claude-code-hub\.tray\.[0-9a-f]{8}$/);
  assert.notStrictEqual(launchAgentLabel('/home/a/.claude-hub'), launchAgentLabel('/home/a/test-hub'));
});

test('the launch agent runs the tray script with osascript and escapes the path', () => {
  const plist = launchAgentPlist({ label: 'com.claude-code-hub.tray.x', script: '/Users/a & b/<hub>/tray/mac/hub-tray.js' });
  assert.match(plist, /<string>\/usr\/bin\/osascript<\/string>\s*<string>-l<\/string>\s*<string>JavaScript<\/string>/);
  assert.match(plist, /<string>\/Users\/a &amp; b\/&lt;hub&gt;\/tray\/mac\/hub-tray\.js<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /<key>AbandonProcessGroup<\/key>\s*<true\/>/);
});

test('--no-autostart on macOS removes only this hub dir\'s launch agent', async (t) => {
  t.mock.method(console, 'log', () => {});
  const agents = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-agents-'));
  t.after(() => fs.rmSync(agents, { recursive: true, force: true }));
  const mine = path.join(agents, `${launchAgentLabel('/hub/a')}.plist`);
  const other = path.join(agents, `${launchAgentLabel('/hub/b')}.plist`);
  fs.writeFileSync(mine, '');
  fs.writeFileSync(other, '');
  const opts = { flag: '--no-autostart', hubDir: '/hub/a', platform: 'darwin', launchAgentsDir: agents };
  assert.strictEqual(await runTrayCommand(opts), true);
  assert.strictEqual(fs.existsSync(mine), false);
  assert.strictEqual(fs.existsSync(other), true);
  assert.strictEqual(await runTrayCommand(opts), true);
});

test('the page turns autostart on and off, and the Run value is its only record', async (t) => {
  const w = fakeWindows(t);
  const state = async () => (await autostartState(w.opts)).autostart;
  assert.deepStrictEqual(await autostartState(w.opts), { supported: true, autostart: false, blocked: null });
  await setAutostart(true, w.opts);
  const launcher = path.join(w.hubDir, 'tray', 'launch.vbs');
  assert.deepStrictEqual([...w.runKey], [[w.name, `wscript.exe "${launcher}"`]]);
  assert.deepStrictEqual(w.launched, [['wscript.exe', launcher]]);
  assert.strictEqual(w.trayConfig().port, 4000);
  assert.strictEqual(await state(), true);
  w.runKey.clear();
  assert.strictEqual(await state(), false, 'the tray menu took the value away');
  await setAutostart(true, w.opts);
  assert.strictEqual(w.launched.length, 1, 'a tray that runs is not started again');
  await setAutostart(false, w.opts);
  assert.strictEqual(await state(), false);
  assert.ok(fs.existsSync(path.join(w.hubDir, 'tray.pid')), 'off leaves the tray alone');
  await setAutostart(false, w.opts);
});

test('turning autostart on keeps a saved app id, and --app-id replaces it', async (t) => {
  const w = fakeWindows(t);
  await setAutostart(true, w.opts);
  assert.deepStrictEqual(w.trayConfig().app, { name: 'Claude Code Hub', port: 3540 });
  await setAutostart(true, { ...w.opts, appId: 'abc' });
  await setAutostart(true, { ...w.opts, port: 5000 });
  assert.deepStrictEqual(w.trayConfig().app, { id: 'abc', port: 4000 });
  await setAutostart(true, { ...w.opts, appId: 'def' });
  assert.deepStrictEqual(w.trayConfig().app, { id: 'def', port: 4000 });
});

test('a refused write, no PowerShell and a tray that does not start leave autostart off', async (t) => {
  for (const [setup, error] of [
    [{ fail: { add: 'ERROR: Access is denied.\r\n' } }, /^Could not turn it on: ERROR: Access is denied\.$/],
    [{ fail: { where: 'INFO: not found' } }, /no powershell\.exe/],
    [{ trayStarts: false }, /The tray did not start\. PowerShell scripts may be blocked/],
  ]) {
    const w = fakeWindows(t, setup);
    await assert.rejects(setAutostart(true, w.opts), { status: 500, message: error });
    assert.strictEqual(w.runKey.size, 0);
  }
});

test('a tray that does not start keeps an entry that was there', async (t) => {
  const w = fakeWindows(t, { trayStarts: false });
  w.runKey.set(w.name, 'mine');
  await assert.rejects(setAutostart(true, w.opts), { status: 500 });
  assert.ok(w.runKey.has(w.name));
});

test('a refused delete says so, and autostart stays on', async (t) => {
  const w = fakeWindows(t, { fail: { delete: 'ERROR: Access is denied.' } });
  await setAutostart(true, w.opts);
  await assert.rejects(setAutostart(false, w.opts), { status: 500, message: 'Could not turn it off: ERROR: Access is denied.' });
  assert.strictEqual((await autostartState(w.opts)).autostart, true);
});

test('a hub in a temporary folder can turn autostart off but not on', async (t) => {
  const w = fakeWindows(t);
  const opts = { ...w.opts, root: '/home/a/.npm/_npx/1f/node_modules/claude-code-hub' };
  w.runKey.set(w.name, 'mine');
  assert.match((await autostartState(opts)).blocked, /npm i -g claude-code-hub/);
  await setAutostart(false, opts);
  await assert.rejects(setAutostart(true, opts), { status: 409 });
  assert.strictEqual(w.runKey.size, 0);
  assert.strictEqual(fs.existsSync(path.join(w.hubDir, 'tray')), false);
});

test('temporary installs are npx, pnpm dlx, bunx and the temp folder', () => {
  const tmp = path.resolve('/tmp-x');
  for (const root of [
    'C:\\Users\\a\\AppData\\Local\\npm-cache\\_npx\\1f\\node_modules\\claude-code-hub',
    '/home/a/.cache/pnpm/dlx/1f/node_modules/claude-code-hub',
    'C:\\Users\\a\\AppData\\Local\\pnpm-cache\\dlx\\1f\\node_modules\\claude-code-hub',
    '/var/bunx-501-claude-code-hub@latest/node_modules/claude-code-hub',
    path.join(tmp, 'hub'),
  ])
    assert.strictEqual(temporaryInstall(root, tmp), true, root);
  for (const root of [
    'C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\claude-code-hub',
    '/usr/local/lib/node_modules/claude-code-hub',
    '/home/a/.local/share/pnpm/global/5/node_modules/claude-code-hub',
    '/home/a/dev/claude-code-hub',
  ])
    assert.strictEqual(temporaryInstall(root, tmp), false, root);
});

test('autostart on macOS writes and removes the launch agent', async (t) => {
  const w = fakeWindows(t);
  const launchAgentsDir = path.join(w.hubDir, 'LaunchAgents');
  const system = { run: async () => ({ stdout: 'osascript hub-tray.js' }), launch: w.opts.system.launch };
  const opts = { ...w.opts, platform: 'darwin', launchAgentsDir, system };
  await setAutostart(true, opts);
  assert.strictEqual((await autostartState(opts)).autostart, true);
  const plist = fs.readFileSync(path.join(launchAgentsDir, `${launchAgentLabel(w.hubDir)}.plist`), 'utf8');
  assert.match(plist, /hub-tray\.js/);
  assert.strictEqual(w.launched[0][0], '/usr/bin/osascript');
  assert.strictEqual(w.trayConfig().path, process.env.PATH);
  await setAutostart(false, opts);
  assert.strictEqual((await autostartState(opts)).autostart, false);
});

test('autostart is not offered on Linux', async () => {
  assert.strictEqual(canAutostart('linux'), false);
  const opts = { hubDir: '/unused', platform: 'linux' };
  assert.deepStrictEqual(await autostartState(opts), { supported: false, autostart: false, blocked: null });
  await assert.rejects(setAutostart(true, opts), { status: 409 });
});

test('the macOS tray script parses', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'tray', 'mac', 'hub-tray.js'), 'utf8');
  assert.doesNotThrow(() => new Function(src));
});
