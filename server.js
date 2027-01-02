#!/usr/bin/env node

const { HUB_VERSION, checkArgs, printedUrl } = require('./lib/cli');

// Before the other requires: -v and -h answer at once, and a bad flag never reaches the running-hub check,
// which prints the hub URL with its token.
const cli = checkArgs(process.argv.slice(2));
if (cli.exit !== undefined) {
  (cli.exit ? console.error : console.log)(cli.out);
  process.exit(cli.exit);
}

const { spawn } = require('child_process');
const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const http = require('http');
const tcp = require('net');
const os = require('os');
const path = require('path');
const { actionTable } = require('./lib/actions');
const { HUB_ROOT, selectApps, appRoot, loadApp, conflicts, readApp } = require('./lib/apps');
const { validSettingValue } = require('./lib/settings-schema');
const { userKeys } = require('./lib/keymap');
const { ITEM_OPS, cleanLauncherItems, cleanBlocks } = require('./lib/launcher-items');
const { httpError } = require('./lib/http-error');
const { stripCookie } = require('./lib/cookies');
const { createNetGuard, KEEP_ALIVE_MS } = require('./lib/net-guard');
const { ping, stats } = require('./lib/ipc');
const { keptFile, hasWorkToEnd, readKept, endKept } = require('./lib/kept-terminals');
const { killChild } = require('./lib/kill-child');
const { createPortHealth } = require('./lib/port-health');
const { readRegistry, themeConfig, modThemes } = require('./lib/themes');
const { resolveMods, modAssets, appModEnv, readSurface, modSettings, hubModScript } = require('./lib/mods');
const { pageManifest } = require('./lib/page-manifest');
const { createUpdateCheck } = require('./lib/update-check');
const { liveHub, removeRecord, writeRecord } = require('./lib/hub-record');
const { hideLoggedToken, restartStdio } = require('./lib/hub-log');
const { HUB_PLUGIN, claudeEnv } = require('./lib/install');
const { pluginChecker } = require('./lib/plugin-status');
const { readConfig, serializeConfig, writeConfigFile } = require('./lib/hub-config');
const { assignPorts, chooseLegacyDir, cleanDirPorts } = require('./lib/dir-ports');
const { autostartState, canAutostart, runTrayCommand, setAutostart } = require('./lib/tray');
const { ONBOARDING, findConfigDirs, pluginsToInstall, setupStatus } = require('./lib/onboarding');
const {
  appSettings,
  appsShape,
  applySettings,
  animations,
  configDirSwitch,
  poolSize,
  copyLive,
  MAX_POOL_SIZE,
  settingValues,
} = require('./lib/settings');
const { readDirSettings, writeDirSetting } = require('./lib/dir-settings');

function getArg(name) {
  const idx = process.argv.findIndex((a) => a.startsWith(`--${name}`));
  if (idx === -1) return null;
  const arg = process.argv[idx];
  if (arg.includes('=')) return arg.split('=').slice(1).join('=');
  return process.argv[idx + 1] || null;
}

const DEFAULT_HUB_PORT = 3540;
const HUB_PORT = parseInt(getArg('port') || process.env.PORT || DEFAULT_HUB_PORT, 10);
let hubPort = HUB_PORT;

const POOL_SIZE_FLAG = getArg('pool-size');
const RESTART_DELAY_MS = 500;
// A rate window, not a total: a child may die and recover all session, but one that cannot stay up
// stops being restarted. A consecutive counter cannot express that — anything that starts at all
// clears it, so a child that starts and dies forever restarts forever.
const MAX_RESTARTS = 5;
const RESTART_WINDOW_MS = 60_000;

// One child set per config dir, kept alive after a switch so switching back is instant. Map
// insertion order doubles as LRU: activating a dir re-inserts it at the end.
const pools = new Map();

// Each hub window names its own dir and its previous one on every call; the global active dir is
// only the default for a window that has none yet. URI-encoded, because fetch throws on a header
// value outside Latin-1.
const DIR_HEADER = 'x-hub-config-dir';
const PREVIOUS_HEADER = 'x-hub-previous-config-dir';

const listedDir = (dir) => (typeof dir === 'string' && hubConfig.configDirs.includes(dir) ? dir : null);

function headerDir(req, name) {
  const raw = req.get(name);
  if (!raw) return undefined;
  try {
    return listedDir(decodeURIComponent(raw));
  } catch {
    return null;
  }
}

// Sets req.dir and req.previous. A dir that is no longer listed gets a 409 the page answers with a
// reload; /api/config falls back to the global dir instead, and /api/events reads ?dir=.
function windowDirs(req, res, next) {
  const dir = headerDir(req, DIR_HEADER);
  req.dir = dir === undefined ? hubConfig.activeConfigDir : dir;
  req.previous = headerDir(req, PREVIOUS_HEADER) ?? null;
  if (req.dir || req.path === '/config' || req.path === '/events') return next();
  res.status(409).json({ error: 'This config dir was removed', code: 'unknown_config_dir' });
}

// The global dir, which a new window opens on, and every dir an open window shows.
const shownDirs = () => new Set([hubConfig.activeConfigDir, ...eventClients.keys()]);

// Every sub-app resolves CLAUDE_CONFIG_DIR once at startup into a module constant, so switching
// the dir means restarting the children. Kept on the server, not in the browser: the dir has to
// be known before the first spawn, and the hub already has one localStorage key to reason about.
const HUB_DIR = path.resolve(expandHome(getArg('hub-dir') || process.env.CLAUDE_HUB_DIR || '~/.claude-hub'));
const HUB_CONFIG_FILE = path.join(HUB_DIR, 'config.json');

const TRAY_FLAG = ['--tray', '--autostart', '--no-autostart', '--tray-status'].find((f) => process.argv.includes(f));
// HUB_PORT, not hubPort: a fallback port is for this run only, and the tray finds the running hub in hub.json.
const TRAY_OPTS = { hubDir: HUB_DIR, port: HUB_PORT, defaultPort: DEFAULT_HUB_PORT, appId: getArg('app-id') };
if (TRAY_FLAG) {
  runTrayCommand({
    ...TRAY_OPTS,
    flag: TRAY_FLAG,
    configDir: resolveHubConfig().config.activeConfigDir,
  }).then((ok) => process.exit(ok ? 0 : 1));
}

function cliConfigDir() {
  const dir = getArg('dir') || process.env.CLAUDE_CONFIG_DIR || '~/.claude';
  try {
    return canonicalDir(dir);
  } catch {
    console.error(`Config dir not found: ${dir}`);
    process.exit(1);
  }
}

if (process.argv[2] === 'ext') {
  const { runExt } = require('./lib/ext');
  const ok = runExt(process.argv.slice(3), { hubDir: HUB_DIR, configDir: cliConfigDir, hubVersion: HUB_VERSION });
  process.exit(ok ? 0 : 1);
}

if (process.argv.includes('--install') || process.argv.includes('--uninstall')) {
  const { runInstall, runUninstall } = require('./lib/install');
  const configDir = cliConfigDir();
  let ok;
  if (process.argv.includes('--install')) {
    const { installBuiltInPlugins } = require('./lib/ext');
    const hubOk = runInstall({ hubDir: HUB_DIR, configDir });
    ok = installBuiltInPlugins({ hubDir: HUB_DIR, configDir: () => configDir }) && hubOk;
  } else {
    ok = runUninstall({ configDir });
  }
  process.exit(ok ? 0 : 1);
}

// The dir the hub would use with no saved config. Set by loadHubConfig; the client uses it to keep
// the default dir out of the window title.
let defaultConfigDir = null;

function expandHome(p) {
  return p.startsWith('~') ? p.replace('~', os.homedir()) : p;
}

// Real on-disk spelling (true casing, native separators). One dir is one list entry and one child
// pool whichever way it was typed. Throws when the path does not exist.
function canonicalDir(p) {
  return fs.realpathSync.native(path.resolve(expandHome(p)));
}

function loadHubConfig() {
  const { config, raw, fallback } = resolveHubConfig();
  defaultConfigDir = fallback;
  // Configs saved before canonicalization can hold one dir under two spellings; persist the merge.
  if (serializeConfig(config) !== raw) writeHubConfig(config);
  return config;
}

function resolveHubConfig() {
  const canonical = (p) => {
    try {
      return canonicalDir(p);
    } catch {
      return expandHome(p);
    }
  };
  const fallback = canonical(
    process.env.CLAUDE_CONFIG_DIR || process.env.CLAUDE_DIR || path.join(os.homedir(), '.claude'),
  );
  let raw = '';
  let saved = {};
  try {
    raw = fs.readFileSync(HUB_CONFIG_FILE, 'utf8');
    saved = JSON.parse(raw);
  } catch {}
  const savedDirs = Array.isArray(saved.configDirs) ? saved.configDirs.filter((d) => typeof d === 'string') : [];
  const dirs = [...new Set(savedDirs.map(canonical))];
  if (!dirs.includes(fallback)) dirs.unshift(fallback);
  const savedActive = typeof saved.activeConfigDir === 'string' ? canonical(saved.activeConfigDir) : null;
  const active = dirs.includes(savedActive) ? savedActive : fallback;
  const config = { configDirs: dirs, activeConfigDir: active };
  // Hand-edited only; kept verbatim so a rewrite of the file does not drop it.
  if (saved.terminal && typeof saved.terminal === 'object') config.terminal = saved.terminal;
  if (Array.isArray(saved.apps)) config.apps = saved.apps;
  if (Array.isArray(saved.addons)) config.addons = saved.addons;
  if (Array.isArray(saved.mods)) config.mods = saved.mods;
  if (Array.isArray(saved.extFolders)) config.extFolders = saved.extFolders;
  if (typeof saved.modsEnabled === 'boolean') config.modsEnabled = saved.modsEnabled;
  if (saved.keys !== undefined) config.keys = saved.keys;
  if (saved.voice && typeof saved.voice === 'object') config.voice = saved.voice;
  if (ONBOARDING.includes(saved.onboarding)) config.onboarding = saved.onboarding;
  copyLive(saved, config);
  const savedPrevious = typeof saved.previousConfigDir === 'string' ? canonical(saved.previousConfigDir) : null;
  if (dirs.includes(savedPrevious) && savedPrevious !== active) config.previousConfigDir = savedPrevious;
  const savedLegacy = typeof saved.legacyConfigDir === 'string' ? canonical(saved.legacyConfigDir) : null;
  const claudeHome = canonical(path.join(os.homedir(), '.claude'));
  config.legacyConfigDir = chooseLegacyDir({ saved: savedLegacy, dirs, claudeHome });
  const dirPorts = cleanDirPorts(saved.dirPorts);
  if (Object.keys(dirPorts).length) config.dirPorts = dirPorts;
  return { config, raw, fallback };
}

function writeHubConfig(config) {
  writeConfigFile(HUB_CONFIG_FILE, config);
}

// `ext` and hand edits change the other keys while the hub runs, so a save keeps the file's copy of them.
// `patch` gets the file's copy and returns more keys to write.
function saveHubConfig(patch = () => ({})) {
  let saved = hubConfig;
  try {
    saved = readSavedConfig();
  } catch {}
  writeHubConfig({
    ...saved,
    configDirs: hubConfig.configDirs,
    activeConfigDir: hubConfig.activeConfigDir,
    previousConfigDir: hubConfig.previousConfigDir,
    legacyConfigDir: hubConfig.legacyConfigDir,
    ...patch(saved),
  });
}

// An enabled voice with no named provider is from a hub that picked one at each start.
function saveVoiceProvider() {
  if (hubConfig.voice?.enabled !== true) return;
  const provider = require('./lib/voice').providerToSave(hubConfig.voice);
  if (!provider) return;
  hubConfig.voice = { ...hubConfig.voice, provider };
  saveHubConfig((file) => ({ voice: { ...file.voice, provider } }));
}

function readSavedConfig() {
  return readConfig(path.dirname(HUB_CONFIG_FILE)).config;
}

const hubConfig = loadHubConfig();
saveVoiceProvider();
// What this process loads, against which the `+` list finds the changes that wait for a restart.
const STARTED_CONFIG = { ...hubConfig };
const currentPoolSize = () => poolSize(hubConfig, POOL_SIZE_FLAG);

const { apps: selectedApps, unknown: unknownApps } = selectApps(hubConfig.apps, path.dirname(HUB_CONFIG_FILE));
const ENABLED_APPS = selectedApps.map((a) => loadApp(a, { flagPort: getArg(`${a.id}-port`) })).filter(Boolean);
for (const id of unknownApps) console.log(`Unknown app "${id}" in ${HUB_CONFIG_FILE} has no "path", ignored`);
for (const a of selectedApps) if (a.path) console.log(`${a.id} runs from ${a.path}`);
for (const line of conflicts(ENABLED_APPS)) console.log(line);
if (!selectedApps.length) {
  console.error(`Every app is disabled in ${HUB_CONFIG_FILE}. Enable at least one.`);
  process.exit(1);
}
if (!ENABLED_APPS.length) {
  const ids = selectedApps.map((a) => a.id).join(', ');
  console.error(`No enabled app could load (${ids}). The reasons are logged above.`);
  process.exit(1);
}
const SURFACES = {
  hub: readSurface(__dirname),
  ...Object.fromEntries(ENABLED_APPS.map((a) => [a.id, readSurface(a.root)])),
};
const MODS_OFF = process.argv.includes('--no-mods') || hubConfig.modsEnabled === false;
const MODS = resolveMods(hubConfig, path.dirname(HUB_CONFIG_FILE), {
  warn: console.log,
  surfaces: SURFACES,
  apps: ENABLED_APPS,
  off: MODS_OFF,
});
for (const m of MODS) console.log(`mod ${m.id} changes ${Object.keys(m.targets).join(', ')}`);
const ACTIONS = actionTable(ENABLED_APPS);
let { keys: userKeyMap, lines: keyLines } = userKeys(hubConfig.keys, ENABLED_APPS);
for (const line of keyLines) console.log(`${HUB_CONFIG_FILE}: ${line}`);
// The first enabled app in tab order that declares the capability in its manifest.
const provider = (cap) => ENABLED_APPS.find((a) => a.provides[cap]);
const PROJECTS_APP = provider('projects');
const TERMINAL_APP = provider('terminal');

// Every keystroke into cck's terminal passes through the upgrade proxy below. Windows only, for the
// reasons in cck/lib/priority.js; the children spawned after this still start at normal.
if (process.platform === 'win32' && process.env.CCK_PRIORITY_BOOST !== '0') {
  try {
    if (os.getPriority() > os.constants.priority.PRIORITY_ABOVE_NORMAL)
      os.setPriority(os.constants.priority.PRIORITY_ABOVE_NORMAL);
  } catch {
    /* keep the default priority */
  }
}

// Created before spawnApp so the same host/allowed-hosts decision reaches the
// children. Without that propagation, `--host 0.0.0.0` would expose the hub shell
// while every iframe 403'd on its own Host check.
const net = createNetGuard({ appName: 'Claude Code Hub' });

// cck's embedded terminal, on by default under the hub (standalone cck keeps it opt-in).
// `"terminal": {"enabled": false}` or --disable-terminal turns it off. One token per hub launch,
// shared by every pool: the hub puts it in the kanban iframe's URL fragment and cck checks it on
// the WebSocket. cck applies the rest of its policy (exposure refusal, Origin, session cap) itself.
const TERMINAL = {
  ...(hubConfig.terminal || {}),
  enabled: !!TERMINAL_APP && !process.argv.includes('--disable-terminal') && hubConfig.terminal?.enabled !== false,
  server: getArg('terminal-server') || process.env.CCK_TERMINAL_SERVER || hubConfig.terminal?.server,
};
const TERMINAL_TOKEN = TERMINAL.enabled ? crypto.randomBytes(32).toString('hex') : null;

// Loopback is not a user boundary: any local account can reach the hub port, and /api/config carries
// the terminal token. Persisted, unlike the terminal token, so an installed PWA's cookie outlives a
// hub restart.
const HUB_TOKEN_FILE = path.join(HUB_DIR, 'token');
const TOKEN_COOKIE = 'hub_token';
const TOKEN_COOKIE_RE = /(?:^|;\s*)hub_token=([^;]*)/;
const TOKEN_COOKIE_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;
const LOCKED_PAGE = path.join(__dirname, 'public', 'locked.html');
const HUB_SDK_SERVER = path.join(__dirname, 'packages', 'claude-hub-sdk', 'src', 'server.js');

function loadHubToken() {
  try {
    const saved = fs.readFileSync(HUB_TOKEN_FILE, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(saved)) return saved;
  } catch {}
  const token = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(HUB_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(HUB_TOKEN_FILE, `${token}\n`, { mode: 0o600 });
  return token;
}

const HUB_TOKEN = loadHubToken();
const HUB_TOKEN_BUF = Buffer.from(HUB_TOKEN);

function tokenMatches(candidate) {
  if (typeof candidate !== 'string' || candidate.length !== HUB_TOKEN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(candidate), HUB_TOKEN_BUF);
}

// Scripts, styles, icons and the manifest stay public: they hold no secrets, and Chrome fetches the
// manifest without cookies, so gating it would break PWA install.
function tokenGuard(req, res, next) {
  const isApi = req.path.startsWith('/api/');
  if (!isApi && req.path !== '/' && req.path !== '/index.html') return next();
  if (tokenMatches(req.query.token)) {
    res.cookie(TOKEN_COOKIE, HUB_TOKEN, { httpOnly: true, sameSite: 'strict', maxAge: TOKEN_COOKIE_MAX_AGE_MS });
    if (isApi) return next();
    const url = new URL(req.originalUrl, 'http://hub');
    url.searchParams.delete('token');
    return res.redirect(302, url.pathname + url.search);
  }
  if (tokenMatches(TOKEN_COOKIE_RE.exec(req.headers.cookie || '')?.[1])) return next();
  res.setHeader('Cache-Control', 'no-store');
  if (isApi) return res.status(401).json({ error: 'hub token required' });
  res.status(401).sendFile(LOCKED_PAGE, { cacheControl: false });
}

function childEnv(pool, name) {
  const env = {
    ...process.env,
    PORT: '0',
    CLAUDE_CONFIG_DIR: pool.dir,
    CLAUDE_HUB: '1',
    HUB_URL: `http://localhost:${hubPort}`,
    CLAUDE_HUB_DIR: HUB_DIR,
    HOST: net.BIND_HOST,
    ALLOWED_HOSTS: net.ALLOWED_HOSTS,
    HUB_SDK_SERVER,
  };
  // The app's own process serves its mod files (the SDK's mount), so they load from the app's origin.
  const mods = appModEnv(MODS, name, modValues);
  if (mods) env.HUB_MODS = mods;
  else delete env.HUB_MODS;
  // A setting the app's server needs before any page connects, such as cck's terminal host for
  // the terminals it restores at start. A change later reaches the app through its pages.
  const settings = appValues.get(name);
  if (settings) env.HUB_APP_SETTINGS = JSON.stringify(settings);
  else delete env.HUB_APP_SETTINGS;
  if (TERMINAL.enabled && name === TERMINAL_APP.id) {
    env.CCK_TERMINAL = JSON.stringify(TERMINAL);
    env.CCK_TERMINAL_TOKEN = TERMINAL_TOKEN;
    env.HUB_KEPT_TERMINALS = keptFile(HUB_DIR, pool.dir);
    // The address that outlives this process. Left out when the port is a random one, for this run only.
    const set = proxySets.get(pool.dir);
    if (set && set.ports[name] === set.wanted[name]) env.HUB_APP_URL = `http://127.0.0.1:${set.ports[name]}`;
    else delete env.HUB_APP_URL;
  }
  return env;
}

function spawnApp(pool, name, cmd, args) {
  const child = spawn(cmd, args, {
    cwd: __dirname,
    env: childEnv(pool, name),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });

  let stdoutBuf = '';
  let markReady;
  child.ready = new Promise((resolve) => {
    markReady = resolve;
  });
  child.stdout.on('data', (d) => {
    stdoutBuf += d.toString();
    let nl;
    while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, nl + 1);
      stdoutBuf = stdoutBuf.slice(nl + 1);
      process.stdout.write(`[${name}] ${line}`);
      const match = line.match(/running at http:\/\/localhost:(\d+)/i);
      if (match) {
        pool.ports[name] = parseInt(match[1], 10);
        markReady();
      }
    }
  });
  child.stderr.on('data', (d) => process.stderr.write(`[${name}] ${d}`));
  child.on('exit', (code) => {
    console.log(`[${name}] exited (code ${code})`);
    // The port dies with the child and the OS may hand it to a stranger, so stop dialing it. A child
    // that restartApp replaced can exit after its successor printed a port.
    if (pool.children.get(name) === child) delete pool.ports[name];
    markReady();
    if (pool.retired || pool.children.get(name) !== child) return;
    // Nothing else would ever bring this app back: a pool is only rebuilt when its dir is
    // re-activated.
    const recent = (pool.restarts[name] || []).filter((t) => Date.now() - t < RESTART_WINDOW_MS);
    if (recent.length >= MAX_RESTARTS) {
      console.log(`[${name}] gave up after ${MAX_RESTARTS} restarts in ${RESTART_WINDOW_MS / 1000}s`);
      child.gaveUp = true;
      return;
    }
    recent.push(Date.now());
    pool.restarts[name] = recent;
    setTimeout(() => {
      if (pool.retired) return;
      console.log(`[${name}] restarting (${recent.length}/${MAX_RESTARTS})`);
      spawnApp(pool, name, cmd, args);
    }, RESTART_DELAY_MS).unref();
  });

  pool.children.set(name, child);
  return child;
}

// Asked for by the user, so it does not count toward MAX_RESTARTS and it brings back an app that gave up.
// App id → the pools it ran in. `+` removed it: this process still lists it, but its files are gone.
const removedApps = new Map();

async function restartApp(pool, app) {
  const { id } = app;
  if (removedApps.has(id)) return false;
  pool.restarts[id] = [];
  pool.stopped.delete(id);
  pool.deferred.delete(id);
  await killApp(pool, id);
  if (pool.retired || removedApps.has(id)) return false;
  const child = spawnOne(pool, app);
  await withTimeout(child.ready, 20000);
  return !!pool.ports[id];
}

async function stopApp(pool, { id }) {
  pool.stopped.add(id);
  pool.deferred.delete(id);
  if (id === TERMINAL_APP?.id) await endKeptTerminals(pool);
  await killApp(pool, id);
}

// A deferredStart app that nothing has started yet starts on its first page load: its tab, a pane,
// an action. One the user stopped stays stopped.
function startOnDemand(dir, name) {
  const pool = pools.get(dir);
  if (!pool?.deferred.delete(name)) return;
  console.log(`[${name}] starting on first open`);
  pool.stopped.delete(name);
  const target = ENABLED_APPS.find((a) => a.id === name);
  spawnOne(pool, target);
}

// Out of pool.children before the kill, so the exit handler does not restart it.
async function killApp(pool, id) {
  const old = pool.children.get(id);
  pool.children.delete(id);
  delete pool.ports[id];
  if (old) await killChild(old);
}

function killPool(pool) {
  pool.retired = true;
  return Promise.all([...pool.children.values()].map((child) => killChild(child)));
}

function killAll() {
  return Promise.all([...pools.values()].map(killPool));
}

function withTimeout(promise, ms) {
  let timer;
  const gate = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return Promise.race([promise, gate]).finally(() => clearTimeout(timer));
}

// Returns the live pool for a dir, spawning one when absent and evicting the least recently used
// pool past the pool size. Resolves once every child has printed its port banner (or given up), so
// the caller can hand the client URLs that are actually live.
async function ensurePool(dir) {
  let pool = pools.get(dir);
  if (pool) {
    pools.delete(dir);
    pools.set(dir, pool);
    return pool.ready;
  }
  if (pools.size >= currentPoolSize()) await evictPools(dir);
  // The terminal provider gets its public address at spawn.
  if (listedDir(dir)) await openProxySet(dir).ready;
  pool = pools.get(dir);
  if (pool) return pool.ready;
  // Removed while this waited: its DELETE found no pool to drop.
  if (!listedDir(dir)) return null;
  const stopped = new Set(ENABLED_APPS.filter((a) => a.deferredStart).map((a) => a.id));
  const deferred = new Set([...stopped].filter((id) => !removedApps.has(id)));
  for (const id of removedApps.keys()) stopped.add(id);
  pool = { dir, children: new Map(), ports: {}, restarts: {}, stopped, deferred, retired: false };
  pools.set(dir, pool);
  spawnChildren(pool);
  const ready = [...pool.children.values()].map((c) => c.ready);
  pool.ready = withTimeout(Promise.all(ready), 20000).then(() => pool);
  return pool.ready;
}

const KEPT_START_MS = 3000;
const hasKept = (dir) => TERMINAL.enabled && fs.existsSync(keptFile(HUB_DIR, dir));
const hasToEnd = (dir) => TERMINAL.enabled && hasWorkToEnd(keptFile(HUB_DIR, dir));

// Before a stop: terminals that the provider keeps outside of its processes outlive the kill.
async function endKeptTerminals(pool) {
  const end = TERMINAL_APP?.provides.terminal.end;
  if (!end || !hasToEnd(pool.dir)) return;
  // A stop right after a start comes before the provider's port.
  if (!pool.ports[TERMINAL_APP.id]) await withTimeout(pool.children.get(TERMINAL_APP.id)?.ready, KEPT_START_MS);
  const port = pool.ports[TERMINAL_APP.id];
  const left = await endKept({
    file: keptFile(HUB_DIR, pool.dir),
    url: port && `http://127.0.0.1:${port}${end}`,
    token: TERMINAL_TOKEN,
  });
  for (const t of left) console.log(`[${TERMINAL_APP.id}] terminal ${t.id} may still run in ${t.cwd}`);
}

// Per pool, in order; zeros when the terminal is off. For a restart, only the ones that it ends.
function liveTerminals(poolList, restart = false) {
  if (!TERMINAL.enabled) return Promise.resolve(poolList.map(() => 0));
  return Promise.all(poolList.map((pool) => terminalCount(pool, restart)));
}

// Ending live terminals takes force: true. Without it, answers 409 with the count and returns true.
async function refuseLiveTerminals(req, res, poolList, error, restart = false) {
  if (req.body?.force === true) return false;
  const terminals = (await liveTerminals(poolList, restart)).reduce((a, b) => a + b, 0);
  if (terminals) res.status(409).json({ error, terminals });
  return terminals > 0;
}

// Just after a start the provider has not taken its kept terminals back yet, so their file counts too.
async function terminalCount(pool, restart) {
  const kept = restart ? 0 : readKept(keptFile(HUB_DIR, pool.dir)).length;
  const port = pool.ports[TERMINAL_APP.id];
  if (!port) return kept;
  try {
    const r = await fetch(`http://127.0.0.1:${port}${TERMINAL_APP.provides.terminal.liveWork}`, {
      signal: AbortSignal.timeout(1500),
    });
    const sessions = ((r.ok && (await r.json()).sessions) || []).filter((s) => !s.block);
    return restart ? sessions.filter((s) => !s.survivesRestart).length : Math.max(sessions.length, kept);
  } catch {
    return kept;
  }
}

// A pool whose cck holds live terminals is pinned: killing it would kill running claude sessions.
// When every candidate is pinned the pool size is exceeded rather than losing work.
// A dir an open window shows, and the global dir that a new window opens on, are pinned the same way.
async function evictPools(keepDir) {
  const pinned = shownDirs();
  for (const dir of pools.keys()) if (hasKept(dir)) pinned.add(dir);
  const candidates = [...pools.values()].filter((p) => p.dir !== keepDir && !pinned.has(p.dir));
  const counts = await liveTerminals(candidates);
  for (const [i, p] of candidates.entries()) if (counts[i]) pinned.add(p.dir);
  while (pools.size >= currentPoolSize()) {
    const victim = [...pools.keys()].find((d) => d !== keepDir && !pinned.has(d));
    if (!victim) {
      console.log(`Pool size ${currentPoolSize()} exceeded: every other pool has live terminals or a window`);
      return;
    }
    console.log(`Evicting children for ${victim}`);
    dropPool(victim);
  }
}

// Retired first: a child that exits during the wait must not start again.
function retirePool(pool) {
  pool.retired = true;
  return endKeptTerminals(pool);
}

function dropPool(dir) {
  const pool = pools.get(dir);
  if (!pool) return;
  pools.delete(dir);
  return retirePool(pool).then(() => killPool(pool));
}

// A stop soon after a start can come before the pool of a dir with kept terminals.
async function endAllKept() {
  const started = [...pools.values()].map(retirePool);
  const late = hubConfig.configDirs.filter((dir) => !pools.has(dir) && hasToEnd(dir));
  await withTimeout(Promise.all(late.map(ensurePool)), KEPT_START_MS);
  await Promise.all([...started, ...late.map((dir) => pools.get(dir) && retirePool(pools.get(dir)))]);
}

// Waits for the children, so a POSIX child that ignores SIGTERM still gets SIGKILL before the hub exits.
let shuttingDown = false;
function shutdown({ restart = false } = {}) {
  if (shuttingDown) return;
  shuttingDown = true;
  Promise.resolve(restart ? null : endAllKept())
    .then(killAll)
    .then(() => process.exit(0));
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => shutdown());
process.on('exit', killAll);
process.on('exit', () => removeRecord(HUB_DIR));

// Git Bash + tmux on Windows doesn't deliver signals — read stdin directly. Only a hub that starts
// watches it: a closed stdin would end a CLI command or the running-hub check halfway.
function watchStdin() {
  process.stdin.setEncoding('utf8');
  process.stdin.resume();
  process.stdin.on('data', (data) => {
    const d = data.trim().toLowerCase();
    // Ctrl+C (0x03), Ctrl+D (0x04), or typed "q"/"exit"
    if (data.includes('\x03') || data.includes('\x04') || d === 'q' || d === 'exit') {
      console.log('\nShutting down...');
      shutdown();
    }
  });
  process.stdin.on('end', () => shutdown());
  process.stdin.on('close', () => shutdown());
}

// Raise header size limit to 64KB — localhost cookies from sibling apps can pile up and
// trip Node's default 16KB limit, breaking iframes with HTTP 431.
const HDR_BYTES = 65536;
const NODE_HDR = `--max-http-header-size=${HDR_BYTES}`;

// Children bind ephemeral ports; the public ports belong to the hub's proxies, one set per config
// dir. Browser localStorage is keyed by origin, so a dir's ports have to stay put across restarts
// or the user loses that dir's pins and filters.
function spawnOne(pool, app) {
  return spawnApp(pool, app.id, process.execPath, [NODE_HDR, app.entry]);
}

function spawnChildren(pool) {
  for (const a of ENABLED_APPS) if (!pool.stopped.has(a.id)) spawnOne(pool, a);
}

const basePorts = Object.fromEntries(ENABLED_APPS.map((a) => [a.id, a.port]));

function rewriteOrigin(origin, publicPort, childPort) {
  try {
    const u = new URL(origin);
    if (Number(u.port) !== publicPort) return origin;
    u.port = String(childPort);
    return u.origin;
  } catch {
    return origin;
  }
}

// The socket timeout drops idle sockets before the app's server closes them (KEEP_ALIVE_MS), so a
// request never lands on a socket being closed. It does not cut a slow response.
const proxyAgent = new http.Agent({ keepAlive: true, maxSockets: 64, timeout: KEEP_ALIVE_MS - 5000 });

// Two failures look the same from here and both recover on their own: a pooled socket the child
// closed under us, and a child that is restarting. The port is re-read per attempt, so a replay
// reaches the replacement child rather than the ephemeral port that died with the old one.
const RETRYABLE = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED', 'ECONNREFUSED', 'ETIMEDOUT']);
const MAX_ATTEMPTS = 3;
const ATTEMPT_DELAY_MS = 250;
// A connect to a freshly-bound loopback port is sometimes black-holed on Windows (the child shows
// as LISTENING and answers nothing) and the OS gives up only after ~20s. This caps the connect
// alone, never the response: a sub-app handler may legitimately take minutes on a cold scan, and
// capping time-to-first-byte would kill that request, replay it, and then kill a healthy child.
const CONNECT_TIMEOUT_MS = 3000;
// A restart costs about a second, so a document load waits it out instead of showing an error.
const NAV_PORT_WAIT_MS = 10000;
const API_PORT_WAIT_MS = 2000;

const delay = (ms) => new Promise((r) => setTimeout(r, ms).unref());

// An iframe document load, as opposed to the sub-app's own fetch/XHR.
function isNavigation(req) {
  if (req.headers['sec-fetch-mode']) return req.headers['sec-fetch-mode'] === 'navigate';
  return (req.headers.accept || '').includes('text/html');
}

const runningPort = (pool, name) => (pool?.stopped.has(name) ? undefined : pool?.ports[name]);

// Races the child's own ready promise rather than polling it, so a restarted app starts serving the
// moment it prints its port instead of on the next tick.
async function waitForPort(dir, name, deadline) {
  for (;;) {
    const pool = pools.get(dir);
    const port = pool?.ports[name];
    if (port) return port;
    if (pool?.children.get(name)?.gaveUp || pool?.stopped.has(name)) return null;
    // A listed dir with no pool yet may be in ensurePool's eviction wait, as on a window's first
    // /api/config after a hub restart.
    if (!pool && !listedDir(dir)) return null;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    await Promise.race([pool?.children.get(name)?.ready, delay(Math.min(remaining, 250))]);
  }
}

function noPortReason(dir, name) {
  const pool = pools.get(dir);
  if (!pool) {
    return {
      headline: 'is not running for this config dir',
      detail: 'Switch to this config dir in the hub',
      final: true,
    };
  }
  if (pool.stopped.has(name)) {
    return { headline: 'is stopped', detail: `Start ${name} from the app launcher`, final: true };
  }
  const child = pool.children.get(name);
  if (child?.gaveUp) {
    const detail = `${name} exited after ${MAX_RESTARTS} restarts in ${RESTART_WINDOW_MS / 1000}s. The hub stopped restarting it`;
    return { headline: 'stopped', detail, final: true };
  }
  return { headline: 'is starting', detail: `${name} is starting` };
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// A document load that fails gets a page that reloads itself — the reload the user would do by
// hand. The cap is small because the server already waited NAV_PORT_WAIT_MS before serving this,
// and each reload re-spends that wait. sessionStorage throws when site data is blocked, and a page
// whose only job is to reload must still reload there.
const RETRY_SCRIPT = `<script>
let n = 0;
const k = 'hub-retry:' + location.pathname;
try { n = +(sessionStorage.getItem(k) || 0); sessionStorage.setItem(k, n + 1); } catch {}
if (n < 3) setTimeout(() => location.reload(), 1000);
else { try { sessionStorage.removeItem(k); } catch {} document.getElementById('m').textContent = 'not responding'; }
</script>`;

// A final page (an app stopped by the user or given up on) does not reload: only the user brings that app back.
function retryPage(name, { headline, detail, final }) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(name)}</title>
<style>:root{color-scheme:light dark}body{font:14px system-ui,sans-serif;margin:0;display:grid;place-items:center;height:100vh}
div{text-align:center;opacity:.7}code{font-size:12px;opacity:.6}</style>
</head><body><div><p id="m">${escapeHtml(name)} ${escapeHtml(headline)}${final ? '' : '…'}</p><p><code>${escapeHtml(detail)}</code></p></div>
${final ? '' : RETRY_SCRIPT}</body></html>`;
}

function sendUnavailable(req, res, name, status, reason) {
  if (res.destroyed || res.headersSent) return;
  const { detail } = reason;
  if (isNavigation(req)) {
    res.writeHead(status, { 'Retry-After': '1', 'Content-Type': 'text/html; charset=utf-8' });
    res.end(retryPage(name, reason));
    return;
  }
  // The sub-app's own callers hand the body to .json(): plain text surfaces as a SyntaxError
  // instead of the reason.
  res.writeHead(status, { 'Retry-After': '1', 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: detail }));
}

// The child on childPort, or null when it has been replaced since the connect was tried.
function currentChild(dir, name, childPort) {
  const pool = pools.get(dir);
  return pool?.ports[name] === childPort ? pool.children.get(name) : null;
}

// A busy event loop (cck's cache warmup) must not read as a dead app.
const PING_TIMEOUT_MS = 3000;
// A drop burst fails many requests at once; they share one ping per child.
const pings = new WeakMap();
function pingChild(dir, name, childPort, err) {
  const child = currentChild(dir, name, childPort);
  if (!child) return Promise.resolve(false);
  if (!pings.has(child)) {
    const alive = ping(child, PING_TIMEOUT_MS).then((ok) => {
      pings.delete(child);
      if (ok) console.warn(`[${name}] answers over IPC at 127.0.0.1:${childPort} (${err.code}) - keeping it`);
      return ok;
    });
    pings.set(child, alive);
  }
  return pings.get(child);
}

// A drop burst fails dozens of connects that the next attempt fixes, so retries are counted and
// logged as one line per app every RETRY_LOG_MS. The IPC check, a replace and a failure log at once.
const RETRY_LOG_MS = 5 * 60_000;
const retryCounts = new Map();
function countRetry(name, code) {
  const key = `${name} ${code}`;
  const entry = retryCounts.get(key) || { name, code, n: 0 };
  entry.n++;
  retryCounts.set(key, entry);
}
setInterval(() => {
  for (const { name, code, n } of retryCounts.values()) {
    console.log(`[${name}] ${n} connects failed (${code}) and were retried in the last ${RETRY_LOG_MS / 60_000} min`);
  }
  retryCounts.clear();
}, RETRY_LOG_MS).unref();

const ALIVE_WAIT_MS = 30000;
const MAX_BACKOFF_MS = 2000;

// Returns {wait} before the next connect attempt, or {headline, detail} to give up with. A pong
// moves budget.deadline to ALIVE_WAIT_MS from now: the child runs, so the request waits out the drop.
async function afterConnectFailure(dir, name, childPort, err, attempt, budget) {
  const next = await nextAttempt(dir, name, childPort, err, attempt, budget);
  if (next.wait) countRetry(name, err.code);
  return next;
}

async function nextAttempt(dir, name, childPort, err, attempt, budget) {
  if (attempt < MAX_ATTEMPTS) return { wait: ATTEMPT_DELAY_MS };
  if (attempt === MAX_ATTEMPTS) {
    if (!(await pingChild(dir, name, childPort, err))) {
      replaceChild(dir, name, childPort, err);
      return { headline: 'is restarting', detail: `${name} did not answer over TCP (${err.code}) or IPC` };
    }
    budget.deadline = Math.max(budget.deadline, Date.now() + ALIVE_WAIT_MS);
  }
  const wait = Math.min(ATTEMPT_DELAY_MS * 2 ** (attempt - MAX_ATTEMPTS + 1), MAX_BACKOFF_MS);
  if (Date.now() + wait < budget.deadline) return { wait };
  // Its listener is gone or stuck while the process lives on. A new process gets a new port.
  if (currentChild(dir, name, childPort)) {
    console.warn(`[${name}] answers over IPC, but connects to 127.0.0.1:${childPort} kept failing (${err.code})`);
    replaceChild(dir, name, childPort, err);
  }
  return {
    headline: 'is restarting',
    detail: `${name} answers over IPC, but connects to it kept failing (${err.code}) for ${ALIVE_WAIT_MS / 1000}s`,
  };
}

// A pooled socket the child closed under us is normal and recovers on the next attempt. A port that
// never completes a connect does not, so the child is replaced and the respawn gives it a new one.
function replaceChild(dir, name, childPort, err) {
  const child = currentChild(dir, name, childPort);
  if (!child) return;
  console.log(`[${name}] unreachable at 127.0.0.1:${childPort} (${err.code}) - replacing it`);
  delete pools.get(dir).ports[name];
  killChild(child);
}

const connectTimeoutError = (name, childPort) =>
  Object.assign(new Error(`no connect to ${name} at 127.0.0.1:${childPort}`), { code: 'ETIMEDOUT' });

// Fires only while the socket is still connecting, so a slow handler is never interrupted.
function capConnect(upstream, name, childPort) {
  upstream.on('socket', (socket) => {
    if (!socket.connecting) return;
    const timer = setTimeout(() => upstream.destroy(connectTimeoutError(name, childPort)), CONNECT_TIMEOUT_MS);
    const clear = () => clearTimeout(timer);
    socket.once('connect', clear);
    upstream.once('close', clear);
  });
}

// Resolves null once the response is committed (or the client is gone), or the error when nothing
// has been written yet and the caller may still retry.
const MAX_REPLAY_BODY = 1024 * 1024;

// Resolves the whole body when it is small enough to keep for a retry, else null (the body then
// streams once). A chunked body has no length up front, so it streams too.
function readReplayBody(req) {
  const te = req.headers['transfer-encoding'];
  const cl = req.headers['content-length'];
  if (te) return Promise.resolve(null);
  if (cl === undefined) return Promise.resolve(Buffer.alloc(0));
  const len = Number(cl);
  if (!Number.isSafeInteger(len) || len > MAX_REPLAY_BODY) return Promise.resolve(null);
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.once('end', () => resolve(Buffer.concat(chunks)));
    req.once('error', () => resolve(undefined));
    req.once('close', () => {
      if (!req.complete) resolve(undefined);
    });
  });
}

function forward(name, req, res, childPort, headers, body, onUpstream) {
  return new Promise((resolve) => {
    const upstream = http.request(
      { host: '127.0.0.1', port: childPort, method: req.method, path: req.url, headers, agent: proxyAgent },
      (u) => {
        res.writeHead(u.statusCode, u.headers);
        u.pipe(res);
        resolve(null);
      },
    );
    onUpstream(upstream);
    capConnect(upstream, name, childPort);
    upstream.on('error', (err) => {
      if (res.headersSent) {
        res.end();
        resolve(null);
        return;
      }
      resolve(err);
    });
    if (body) upstream.end(body.length ? body : undefined);
    else req.pipe(upstream);
  });
}

// RFC 9110 §7.6.1. The client's "Connection: close" would otherwise close the pooled socket to the
// app too. Transfer-Encoding stays: it frames the body that is piped on.
function stripHopByHop(headers) {
  for (const h of (headers.connection || '').split(',')) delete headers[h.trim().toLowerCase()];
  for (const h of ['connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'upgrade']) delete headers[h];
}

// Host is forwarded untouched so the child's hostGuard still sees what the browser sent. Origin is
// the one header the child cannot judge on its own: its guard compares the port to its own
// ephemeral one, so the public-port spelling is mapped to the child's; anything else passes
// through as-is and the child rejects it. Cookies on localhost are shared across ports, so the
// browser sends the hub's own token cookie to every app; it never reaches a child.
function proxyHandler(name, set) {
  const { dir } = set;
  return async (req, res) => {
    const headers = { ...req.headers };
    const cookie = stripCookie(headers.cookie, TOKEN_COOKIE);
    if (cookie) headers.cookie = cookie;
    else delete headers.cookie;
    stripHopByHop(headers);
    // req is consumed by the first attempt, so a request is re-sent only from its kept body. Waiting
    // for a port is not a replay — nothing has been sent yet — so every request gets the same wait.
    const body = await readReplayBody(req);
    if (body === undefined) return;
    // One deadline for the whole request, not one per attempt: a retry must not re-spend the wait.
    const budget = { deadline: Date.now() + (isNavigation(req) ? NAV_PORT_WAIT_MS : API_PORT_WAIT_MS) };
    if (isNavigation(req)) startOnDemand(dir, name);
    // One listener for the request, however many attempts it takes.
    let current = null;
    res.once('close', () => current?.destroy());

    for (let attempt = 1; !res.destroyed; attempt++) {
      const childPort = await waitForPort(dir, name, budget.deadline);
      if (!childPort) {
        sendUnavailable(req, res, name, 503, noPortReason(dir, name));
        return;
      }
      if (req.headers.origin) {
        headers.origin = rewriteOrigin(req.headers.origin, set.ports[name], childPort);
      }
      const err = await forward(name, req, res, childPort, headers, body, (u) => {
        current = u;
      });
      if (!err) return;
      if (body === null || !RETRYABLE.has(err.code)) {
        sendUnavailable(req, res, name, 502, { headline: 'did not respond', detail: err.message });
        return;
      }
      const next = await afterConnectFailure(dir, name, childPort, err, attempt, budget);
      if (!next.wait) {
        sendUnavailable(req, res, name, 503, next);
        return;
      }
      await delay(next.wait);
    }
  };
}

// WebSocket upgrades (cck's terminal) are tunnelled as raw bytes for every app. Host and Origin get
// the same treatment as proxyHandler; the child runs its own upgrade checks, and a child with no
// upgrade listener closes the socket.
function proxyUpgrade(name, set) {
  const { dir } = set;
  return async (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const childPort = await waitForPort(dir, name, Date.now() + API_PORT_WAIT_MS);
    if (!childPort || socket.destroyed) {
      socket.destroy();
      return;
    }
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const header = req.rawHeaders[i].toLowerCase();
      let value = req.rawHeaders[i + 1];
      if (header === 'origin') value = rewriteOrigin(value, set.ports[name], childPort);
      if (header === 'cookie' && !(value = stripCookie(value, TOKEN_COOKIE))) continue;
      lines.push(`${req.rawHeaders[i]}: ${value}`);
    }
    const budget = { deadline: Date.now() + NAV_PORT_WAIT_MS };
    tunnel(dir, name, childPort, `${lines.join('\r\n')}\r\n\r\n`, head, socket, 1, budget);
  };
}

// A connect that never opened follows the same retry rule as proxyHandler.
function tunnel(dir, name, childPort, request, head, socket, attempt, budget) {
  let connected = false;
  const upstream = tcp.connect(childPort, '127.0.0.1', () => {
    connected = true;
    clearTimeout(connectTimer);
    upstream.write(request);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const connectTimer = setTimeout(() => upstream.destroy(connectTimeoutError(name, childPort)), CONNECT_TIMEOUT_MS);
  const onSocketClose = () => upstream.destroy();
  socket.on('close', onSocketClose);
  upstream.on('error', async (err) => {
    if (connected || socket.destroyed) {
      socket.destroy();
      return;
    }
    clearTimeout(connectTimer);
    socket.off('close', onSocketClose);
    upstream.removeAllListeners('close');
    const next = await afterConnectFailure(dir, name, childPort, err, attempt, budget);
    if (!next.wait || socket.destroyed) {
      socket.destroy();
      return;
    }
    await delay(next.wait);
    if (socket.destroyed) return;
    tunnel(dir, name, childPort, request, head, socket, attempt + 1, budget);
  });
  upstream.on('close', () => socket.destroy());
}

// `servers` collects every server bound, the random-port fallback too, so a caller can close them.
// A proxy passes originPort: false, so the hub's Origin check keeps the hub port when a proxy binds
// after it.
function listenWithFallback(handler, port, onReady, label, { onUpgrade, originPort, servers = [] } = {}) {
  const opts = { maxHeaderSize: HDR_BYTES, onUpgrade, originPort };
  const server = net.listenLoopback(handler, port, onReady, opts);
  servers.push(server);
  server.on('error', (err) => {
    if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') throw err;
    console.log(`${label}port ${port} in use, trying random port...`);
    servers.push(net.listenLoopback(handler, 0, onReady, opts));
  });
}

// One set of public ports per config dir, so each dir's apps have their own origins (and browser
// storage), and a request goes to the dir that owns the port, not to the active dir. The legacy
// dir keeps the base ports; the others get a block from config.json `dirPorts`.
const proxySets = new Map();

function openProxySet(dir) {
  if (proxySets.has(dir)) return proxySets.get(dir);
  const legacy = dir === hubConfig.legacyConfigDir;
  const ids = ENABLED_APPS.map((a) => a.id);
  const reserved = [HUB_PORT, ...Object.values(basePorts)];
  for (const other of proxySets.values()) reserved.push(...Object.values(other.ports));
  const wanted = legacy
    ? { ...basePorts }
    : assignPorts(hubConfig.dirPorts ?? {}, dir, ids, { base: HUB_PORT + 10, reserved });
  const set = { dir, wanted, ports: { ...wanted }, servers: [] };
  proxySets.set(dir, set);
  set.ready = Promise.all(
    ids.map(
      (name) =>
        new Promise((resolve) => {
          const onReady = (actual) => {
            set.ports[name] = actual;
            resolve();
          };
          const opts = { onUpgrade: proxyUpgrade(name, set), originPort: false, servers: set.servers };
          listenWithFallback(proxyHandler(name, set), wanted[name] ?? 0, onReady, `[${name}] `, opts);
        }),
    ),
  ).then(() => {
    if (!legacy) saveDirPorts(set, wanted);
  });
  return set;
}

// Only ports bound as asked are saved: a random fallback is for this run, and the next run tries
// the saved port again.
function saveDirPorts(set, wanted) {
  if (proxySets.get(set.dir) !== set) return;
  const bound = Object.fromEntries(Object.entries(wanted).filter(([id, p]) => set.ports[id] === p));
  const saved = hubConfig.dirPorts?.[set.dir] ?? {};
  if (Object.entries(bound).every(([id, p]) => saved[id] === p)) return;
  const next = { ...saved, ...bound };
  // Merged into the file's copy: its other entries may be hand edits made while the hub runs.
  saveHubConfig((file) => {
    hubConfig.dirPorts = { ...cleanDirPorts(file.dirPorts), [set.dir]: next };
    return { dirPorts: hubConfig.dirPorts };
  });
}

// The legacy set stays open: its ports are the base ports that flags, scripts and tests name.
function closeProxySet(dir) {
  const set = proxySets.get(dir);
  if (!set || dir === hubConfig.legacyConfigDir) return;
  proxySets.delete(dir);
  for (const server of set.servers) {
    server.close(() => {});
    server.closeAllConnections?.();
  }
}

function listenProxies() {
  for (const dir of hubConfig.configDirs) openProxySet(dir);
}

const app = express();

// Mounted before the routes below, which are registered ahead of the first
// app.use() and would otherwise bypass the guards entirely.
app.use(net.hostGuard);
app.use(net.frameGuard);
app.use(net.originGuard);
app.use(tokenGuard);
app.use(express.json());
app.use('/api', windowDirs);

// The hub's CSS variables per color theme and mode, read from the same registry generate-themes.mjs
// compiles into each sub-app's themes.css. Served rather than hand-copied into public/app.js so there
// is one source of truth.
// Read once — themes.json only changes when the generator is re-run, which restarts the hub anyway.
const THEME_REGISTRY = readRegistry();
// Read on each /api/config, so an edit applies on the next page load.
const USER_THEMES_FILE = path.join(HUB_DIR, 'themes.json');
const MOD_THEMES = modThemes(THEME_REGISTRY, MODS, console.log);

function appsConfig(dir = hubConfig.activeConfigDir) {
  const { ports } = proxySets.get(dir) ?? proxySets.get(hubConfig.activeConfigDir);
  return Object.fromEntries(
    ENABLED_APPS.map((a) => {
      const entry = {
        name: a.name,
        url: `http://localhost:${ports[a.id]}`,
        icon: a.icon,
        loading: a.loading,
        publishes: a.publishes,
      };
      if (a.hidden) entry.hidden = true;
      if (a.deferredStart) entry.deferredStart = true;
      if (a.settings.length) entry.settings = appValues.get(a.id);
      if (TERMINAL_TOKEN && a.id === TERMINAL_APP.id) entry.terminalToken = TERMINAL_TOKEN;
      return [a.id, entry];
    }),
  );
}

// A git checkout updates through git, not npm.
const updateCheck = createUpdateCheck({
  current: HUB_VERSION,
  enabled: !process.env.CLAUDE_HUB_NO_UPDATE_CHECK && !fs.existsSync(path.join(__dirname, '.git')),
});

// The page holds this open and reloads when a new run answers, because the tray cannot reach its window.
const BOOT_ID = crypto.randomBytes(8).toString('hex');
// The open streams by the dir their window shows: that dir's pool is pinned while one is open.
const eventClients = new Map();

app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  res.flushHeaders();
  res.write(`retry: 2000\nevent: boot\ndata: ${BOOT_ID}\n\n`);
  const dir = listedDir(req.query.dir);
  if (!dir) return;
  if (!eventClients.has(dir)) eventClients.set(dir, new Set());
  const clients = eventClients.get(dir);
  clients.add(res);
  // For a window that missed a change while its stream was down.
  res.write(animationsEvent());
  res.write(modSettingsEvent());
  if (voice) res.write(voiceEvent());
  req.on('close', () => {
    clients.delete(res);
    if (!clients.size && eventClients.get(dir) === clients) eventClients.delete(dir);
  });
});

const animationsEvent = () => `event: animations\ndata: ${animations(hubConfig)}\n\n`;
const modSettingsEvent = () => `event: mod-settings\ndata: ${JSON.stringify(modValues)}\n\n`;

const voiceEvent = () => `event: voice\ndata: ${JSON.stringify(voice.state())}\n\n`;

function sendToWindows(event) {
  for (const clients of eventClients.values()) for (const res of clients) res.write(event);
}

app.get('/api/update', async (_req, res) => {
  res.json({ version: HUB_VERSION, update: await updateCheck.update() });
});

// A window that names its dir gets that dir's pool started, as after a hub restart; the answer
// waits only for the proxy ports, and the proxy holds each frame's first request until its app is
// up. A call with no header never spawns, so the running-hub check of a second start answers at once.
app.get('/api/config', async (req, res) => {
  let dir = req.dir;
  if (dir && req.get(DIR_HEADER) && !pools.has(dir)) {
    ensurePool(dir).catch(() => {});
    await openProxySet(dir).ready;
    dir = listedDir(dir);
  }
  const dirFallback = !dir;
  if (!dir) dir = hubConfig.activeConfigDir;
  res.json({
    ...themeConfig(THEME_REGISTRY, { userFile: USER_THEMES_FILE, extra: MOD_THEMES }),
    apps: appsConfig(dir),
    actions: ACTIONS,
    keys: userKeyMap,
    activeConfigDir: dir,
    dirFallback,
    defaultConfigDir,
    configDirSwitch: configDirSwitch(hubConfig),
    animations: animations(hubConfig),
    modSettings: modValues,
    voice: voice && { ...voice.state(), commands: voice.commands },
    version: HUB_VERSION,
    onboarding: process.env.CLAUDE_HUB_NO_ONBOARDING ? 'skipped' : (hubConfig.onboarding ?? null),
  });
});

// The dir a swap from `from` goes to: the window's previous dir, else the last dir any window left,
// else the other of exactly two.
function swapTarget(from, previous) {
  const dirs = hubConfig.configDirs;
  for (const d of [previous, hubConfig.previousConfigDir]) if (d && d !== from && dirs.includes(d)) return d;
  return dirs.length === 2 ? dirs.find((d) => d !== from) : null;
}

app.get('/api/config-dirs', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ dirs: hubConfig.configDirs, active: req.dir, previous: swapTarget(req.dir, req.previous) });
});

// Normalizes a typed path to its real on-disk form (true casing, native separators) so cck's
// strict === project match and cost's abs->encoded transform both hit, and so the config-dir list
// holds one spelling per dir.
function resolveDir(input) {
  if (typeof input !== 'string' || !input.trim()) return { error: 'path is required', status: 400 };
  let resolved;
  try {
    resolved = canonicalDir(input.trim());
  } catch {
    return { error: 'Path not found', status: 404 };
  }
  if (!fs.statSync(resolved).isDirectory()) return { error: 'Not a directory', status: 400 };
  return { path: resolved };
}

app.post('/api/config-dirs', (req, res) => {
  const r = resolveDir(req.body?.path);
  if (r.error) {
    res.status(r.status).json({ error: r.error });
    return;
  }
  if (!hubConfig.configDirs.includes(r.path)) {
    hubConfig.configDirs.push(r.path);
    saveHubConfig();
    openProxySet(r.path);
  }
  res.json({ path: r.path });
});

// Another window may show the removed dir: its stream gets dir-removed and the page reloads on the
// global dir. Removing the global dir makes the requester's dir the global one.
app.delete('/api/config-dirs', async (req, res) => {
  const from = req.dir;
  const raw = typeof req.body?.path === 'string' ? req.body.path : '';
  const target = resolveDir(raw).path ?? raw;
  if (target === from) {
    res.status(400).json({ error: 'Cannot remove the active config dir' });
    return;
  }
  const pool = pools.get(target) ?? (hasToEnd(target) && listedDir(target) ? await ensurePool(target) : null);
  if (pool && (await refuseLiveTerminals(req, res, [pool], 'The config dir has live terminals'))) return;
  if (!hubConfig.configDirs.includes(target)) {
    res.json({ ok: true });
    return;
  }
  hubConfig.configDirs = hubConfig.configDirs.filter((d) => d !== target);
  if (hubConfig.previousConfigDir === target) delete hubConfig.previousConfigDir;
  if (hubConfig.activeConfigDir === target) hubConfig.activeConfigDir = from;
  saveHubConfig();
  dropPool(target);
  closeProxySet(target);
  for (const client of eventClients.get(target) ?? []) client.write('event: dir-removed\ndata: \n\n');
  res.json({ ok: true });
});

// Starts the pool even when the target is already the global dir: an evicted pool can be any dir's.
async function activateConfigDir(target, from, previous) {
  const moved = target !== from;
  if (moved) console.log(`Switching CLAUDE_CONFIG_DIR -> ${target}`);
  await Promise.all([ensurePool(target), openProxySet(target).ready]);
  if (!listedDir(target)) return null;
  if (moved) hubConfig.previousConfigDir = from;
  if (moved || target !== hubConfig.activeConfigDir) {
    hubConfig.activeConfigDir = target;
    saveHubConfig();
  }
  return { apps: appsConfig(target), active: target, previous: swapTarget(target, moved ? from : previous) };
}

async function sendActivated(req, res, target) {
  const r = await activateConfigDir(target, req.dir, req.previous);
  if (r) res.json(r);
  else res.status(404).json({ error: 'The config dir was removed' });
}

// The response carries the app URLs so the client reloads every iframe against the new set.
app.post('/api/config-dirs/activate', async (req, res) => {
  const target = typeof req.body?.path === 'string' ? req.body.path : '';
  if (!hubConfig.configDirs.includes(target)) {
    res.status(404).json({ error: 'Unknown config dir; add it first' });
    return;
  }
  await sendActivated(req, res, target);
});

app.post('/api/config-dirs/swap', async (req, res) => {
  const target = swapTarget(req.dir, req.previous);
  if (!target) {
    res.status(409).json({ error: 'No previous config dir' });
    return;
  }
  await sendActivated(req, res, target);
});

// Apps changes need a hub restart: the app list is read once at startup.
const CONFIG_BASE = path.dirname(HUB_CONFIG_FILE);
const RUNNING_APPS = appsShape(appSettings(hubConfig.apps, CONFIG_BASE));
const appNames = new Map(ENABLED_APPS.map((a) => [a.id, a.name]));

// An app that is off has no loaded manifest, so its name is read on first use.
function appName(a) {
  if (!appNames.has(a.id)) {
    let name = a.id;
    try {
      name = readApp(appRoot(a, HUB_ROOT, require.resolve), a.id).manifest.name;
    } catch {}
    appNames.set(a.id, name);
  }
  return appNames.get(a.id);
}

// Only a running app has its manifest loaded, so only it lists settings.
const SETTING_SCHEMAS = Object.fromEntries(
  ENABLED_APPS.filter((a) => a.settings.length).map((a) => [a.id, a.settings]),
);
const DIR_SETTINGS = Object.fromEntries(
  ENABLED_APPS.filter((a) => a.dirSettings.length).map((a) => [a.id, a.dirSettings]),
);
// A mod that changes no running page has nothing to set.
const MODS_WITH_SETTINGS = MODS.filter((m) => m.settings.length && Object.keys(m.targets).length);
const MOD_SCHEMAS = Object.fromEntries(MODS_WITH_SETTINGS.map((m) => [m.id, m.settings]));
const savedEntry = (list, id) => (Array.isArray(list) ? list.find((e) => e?.id === id) : undefined);
// These settings apply at once, so the hub keeps their values here and in each page's welcome.
const appValues = new Map();
let modValues = {};
function loadSettingValues(saved) {
  for (const [id, schema] of Object.entries(SETTING_SCHEMAS))
    appValues.set(id, settingValues(schema, savedEntry(saved.apps, id)?.settings));
  modValues = Object.fromEntries(
    MODS_WITH_SETTINGS.map((m) => [m.id, settingValues(m.settings, savedEntry(saved.mods, m.id)?.settings)]),
  );
}
loadSettingValues(hubConfig);

// The open pages get a change from their window. The app's process writes the values into the page it serves next.
function sendModSettings() {
  sendToWindows(modSettingsEvent());
  for (const { children } of pools.values())
    for (const [id, child] of children) {
      const settings = modSettings(MODS, id, modValues);
      if (settings && child.connected) child.send({ type: 'hub:modSettings', settings }, () => {});
    }
}

function settingsView(saved) {
  const apps = appSettings(Array.isArray(saved.apps) ? saved.apps : [], CONFIG_BASE);
  const withValues = (schema, values) => schema.map((s) => ({ ...s, value: values[s.key] }));
  return {
    configDirSwitch: configDirSwitch(hubConfig),
    animations: animations(hubConfig),
    voice: voice?.state() ?? null,
    autostart: canAutostart(),
    poolSize: currentPoolSize(),
    poolSizeFlag: POOL_SIZE_FLAG !== null,
    maxPoolSize: MAX_POOL_SIZE,
    apps: apps.map((a) => ({
      id: a.id,
      state: a.state,
      deferredStart: a.deferredStart,
      name: appName(a),
      ...(SETTING_SCHEMAS[a.id] && { settings: withValues(SETTING_SCHEMAS[a.id], appValues.get(a.id)) }),
      ...(DIR_SETTINGS[a.id] && { dirSettings: DIR_SETTINGS[a.id] }),
    })),
    mods: MODS_WITH_SETTINGS.map((m) => ({
      id: m.id,
      name: m.title,
      settings: withValues(m.settings, modValues[m.id]),
    })),
    restartNeeded: appsShape(apps) !== RUNNING_APPS,
    keys: userKeyMap,
    keyWarnings: keyLines,
    keeps: ENABLED_APPS.filter((a) => a.keeps.length).map((a) => ({ id: a.id, name: appName(a), combos: a.keeps })),
  };
}

function readSettingsConfig(res) {
  try {
    return readSavedConfig();
  } catch (e) {
    res.status(500).json({ error: e.message });
    return null;
  }
}

app.get('/api/settings', (_req, res) => {
  const saved = readSettingsConfig(res);
  if (!saved) return;
  if (voice?.lookForHex()) sendToWindows(voiceEvent());
  res.setHeader('Cache-Control', 'no-store');
  res.json(settingsView(saved));
});

// Writes config.json from its copy on disk, so `ext` and hand edits made while the hub runs stay.
app.post('/api/settings', (req, res) => {
  if (req.body?.poolSize !== undefined && POOL_SIZE_FLAG !== null) {
    res.status(409).json({ error: '--pool-size sets the pool size for this run' });
    return;
  }
  if (req.body?.voice !== undefined && !voice) {
    res.status(409).json({ error: 'Voice is off' });
    return;
  }
  const saved = readSettingsConfig(res);
  if (!saved) return;
  const r = applySettings(saved, req.body, CONFIG_BASE, SETTING_SCHEMAS, ENABLED_APPS, MOD_SCHEMAS);
  if (r.error) {
    res.status(400).json({ error: r.error });
    return;
  }
  writeHubConfig(r.config);
  copyLive(r.config, hubConfig);
  if (req.body.keys !== undefined) ({ keys: userKeyMap, lines: keyLines } = userKeys(r.config.keys, ENABLED_APPS));
  loadSettingValues(r.config);
  if (req.body.animations !== undefined) sendToWindows(animationsEvent());
  if (req.body.voice !== undefined) {
    hubConfig.voice = r.config.voice;
    voice.setProvider(r.config.voice.provider);
    sendToWindows(voiceEvent());
  }
  if (req.body.mod !== undefined) sendModSettings();
  res.json(settingsView(r.config));
});

// Apart from GET /api/settings, so the modal opens without waiting for an app.
app.get('/api/settings/dir', async (req, res) => {
  const read = async ([id, settings]) => {
    const port = runningPort(pools.get(req.dir), id);
    return [id, port ? await readDirSettings(settings, port) : {}];
  };
  const values = await Promise.all(Object.entries(DIR_SETTINGS).map(read));
  res.setHeader('Cache-Control', 'no-store');
  res.json(Object.fromEntries(values));
});

app.post('/api/settings/dir', async (req, res) => {
  const { app: id, key, value } = req.body ?? {};
  const target = ENABLED_APPS.find((a) => a.id === id);
  const setting = target?.dirSettings.find((s) => s.key === key);
  if (!setting || !validSettingValue(setting, value)) {
    res.status(400).json({ error: setting ? `Not a value of "${setting.label}"` : 'Unknown app or setting' });
    return;
  }
  const port = await waitForPort(req.dir, id, Date.now() + API_PORT_WAIT_MS);
  if (!port) {
    res.status(503).json({ error: `${target.name} ${noPortReason(req.dir, id).headline}` });
    return;
  }
  try {
    await writeDirSetting(setting, port, value);
    res.json({ value });
  } catch (err) {
    res.status(502).json({ error: `${target.name} did not save "${setting.label}": ${err.message}` });
  }
});

// Apart from GET /api/settings, so the modal opens without waiting for the system entry. The entry is the
// only record: nothing goes to config.json, so the tray's menu and the flags always agree with the page.
app.get('/api/settings/autostart', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await autostartState(TRAY_OPTS));
});

function exclusive(busyText) {
  let busy = false;
  return async (job) => {
    if (busy) throw httpError(409, busyText);
    busy = true;
    try {
      return await job();
    } finally {
      busy = false;
    }
  };
}

const withAutostartLock = exclusive('The last change to this setting is still running');

app.post('/api/settings/autostart', async (req, res) => {
  const on = req.body?.on;
  if (typeof on !== 'boolean') {
    res.status(400).json({ error: 'on must be a boolean' });
    return;
  }
  try {
    await withAutostartLock(() => setAutostart(on, TRAY_OPTS));
    res.json(await autostartState(TRAY_OPTS));
  } catch (err) {
    res.status(err.status ?? 500).json({ error: err.message, autostart: await autostartState(TRAY_OPTS) });
  }
});

// The setup checklist runs the same commands a user would type, in a child hub process: --install and
// ext install call the claude CLI with execSync.
const SETUP_PLUGINS = [
  { ...HUB_PLUGIN, name: 'Hub skill', args: ['--install'] },
  ...ENABLED_APPS.filter((a) => a.plugin).map((a) => ({ ...a.plugin, name: a.name, args: ['ext', 'install', a.id] })),
];
const SETUP_TIMEOUT_MS = 120_000;

function runHub(args, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [__filename, ...args, '--hub-dir', HUB_DIR], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: SETUP_TIMEOUT_MS,
    });
    let output = '';
    const add = (d) => (output += d);
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    child.on('error', (e) => resolve({ ok: false, output: e.message }));
    child.on('close', (code) => resolve({ ok: code === 0, output: output.trim() }));
  });
}

function currentSetup(dir = hubConfig.activeConfigDir) {
  return setupStatus({
    autostart: canAutostart(),
    configDirs: hubConfig.configDirs,
    activeConfigDir: dir,
    candidates: findConfigDirs({ home: os.homedir(), known: hubConfig.configDirs, hubDir: HUB_DIR }),
    plugins: SETUP_PLUGINS,
  });
}

const withSetupLock = exclusive('Another setup step or install is running');

async function setupJob(req, res, job) {
  try {
    await withSetupLock(async () => {
      const r = await job();
      res.status(r.ok ? 200 : 500).json({ ...r, setup: currentSetup(req.dir) });
    });
  } catch (err) {
    if (err.status !== 409) throw err;
    res.status(409).json({ error: err.message });
  }
}

app.get('/api/setup', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(currentSetup(req.dir));
});

app.post('/api/setup', (req, res) => {
  const value = req.body?.onboarding;
  if (!ONBOARDING.includes(value)) {
    res.status(400).json({ error: `onboarding must be one of ${ONBOARDING.join(', ')}` });
    return;
  }
  const saved = readSettingsConfig(res);
  if (!saved) return;
  hubConfig.onboarding = value;
  writeHubConfig({ ...saved, onboarding: value });
  res.json({ onboarding: value });
});

async function installPlugins(dir, which) {
  const outputs = [];
  let pending = pluginsToInstall(dir, SETUP_PLUGINS, which);
  while (pending.length) {
    const next = pending[0];
    const r = await runHub([...next.args, '--dir', dir]);
    outputs.push(r.output);
    pending = pluginsToInstall(dir, SETUP_PLUGINS, which);
    if (!r.ok || pending[0]?.id === next.id) return { dir, ok: false, output: outputs.join('\n') };
  }
  return { dir, ok: true, output: outputs.join('\n') };
}

// `optional: true` also installs the optional plugins that are missing.
app.post('/api/setup/plugins', (req, res) => {
  const which = { optional: req.body?.optional === true };
  const all = req.body?.all === true;
  const dir = req.body?.dir;
  if (!all && !hubConfig.configDirs.includes(dir)) {
    res.status(404).json({ error: 'Unknown config dir; add it first' });
    return;
  }
  setupJob(req, res, async () => {
    const dirs = all ? hubConfig.configDirs.filter((d) => pluginsToInstall(d, SETUP_PLUGINS, which).length) : [dir];
    const results = [];
    for (const d of dirs) results.push(await installPlugins(d, which));
    return {
      ok: results.every((r) => r.ok),
      output: results
        .filter((r) => r.output)
        .map((r) => `${r.dir}\n${r.output}`)
        .join('\n\n'),
      results: results.map(({ dir, ok }) => ({ dir, ok })),
    };
  });
});

// The stalls hit a few percent of requests, so each round sends several probes per app.
const HEALTH_INTERVAL_MS = 30_000;
const HEALTH_PROBES = 5;
const HEALTH_TIMEOUT_MS = 5000;
const portHealth = createPortHealth();
let healthRunning = false;

async function msUntil(promise) {
  const t = performance.now();
  await promise;
  return performance.now() - t;
}

async function probeApp(dir, id) {
  const port = pools.get(dir)?.ports[id];
  for (let i = 0; port && i < HEALTH_PROBES; i++) {
    const child = currentChild(dir, id, port);
    if (!child) return;
    const answered = fetch(`http://127.0.0.1:${port}/hub-config`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
      .then((r) => r.arrayBuffer())
      .catch(() => {});
    const pong = ping(child, PING_TIMEOUT_MS);
    const [httpMs, ipcMs, ponged] = await Promise.all([msUntil(answered), msUntil(pong), pong]);
    portHealth.record(child, { httpMs, ipcMs: ponged ? ipcMs : null });
  }
}

async function checkPortHealth() {
  if (healthRunning) return;
  healthRunning = true;
  try {
    await Promise.all([...shownDirs()].flatMap((dir) => ENABLED_APPS.map((a) => probeApp(dir, a.id))));
  } finally {
    healthRunning = false;
  }
}

const STATS_TIMEOUT_MS = 1000;
// A restart can wait 20 s for the old server to free its port and 20 s for the new one to answer.
const ITEM_OP_TIMEOUT_MS = 45000;

// The answer of an app's own route, or null when the app does not run, fails or does not answer in time.
async function appJson(pool, id, route, timeout) {
  const port = runningPort(pool, id);
  if (!route || !port) return null;
  try {
    const r = await fetch(`http://127.0.0.1:${port}${route}`, { signal: AbortSignal.timeout(timeout) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

// The app's own rows for the launcher (`launcher.items`), or null when it has none or does not answer in time.
async function launcherItems(pool, a) {
  const answer = await appJson(pool, a.id, a.launcher.items, STATS_TIMEOUT_MS);
  return answer && cleanLauncherItems(answer.items);
}

app.get('/api/apps/stats', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const dir = req.dir;
  const pool = pools.get(dir);
  const check = pluginChecker(dir);
  const plugin = (p) => (p ? check(p) : null);
  const entries = await Promise.all(
    ENABLED_APPS.map(async (a) => {
      const child = pool?.children.get(a.id);
      const slowMs = (child && portHealth.flagged(child)?.worstMs) ?? null;
      const [usage, items] = await Promise.all([stats(child, STATS_TIMEOUT_MS), launcherItems(pool, a)]);
      return [
        a.id,
        {
          ...usage,
          items,
          slowMs,
          stopped: !!pool?.stopped.has(a.id),
          linked: a.linked,
          version: a.version,
          plugin: plugin(a.plugin),
        },
      ];
    }),
  );
  res.json({ hub: { plugin: plugin(HUB_PLUGIN) }, apps: Object.fromEntries(entries) });
});

// Restarting or stopping the terminal provider ends its live terminals, so that takes force: true.
// Start and restart are the same call: both kill the app's process if it has one and spawn it.
const restarting = new Set();
app.post('/api/apps/:id/:op(restart|start|stop)', async (req, res) => {
  const dir = req.dir;
  const pool = pools.get(dir);
  const { id, op } = req.params;
  const target = ENABLED_APPS.find((a) => a.id === id);
  if (!pool || !target) {
    res.status(404).json({ error: 'Unknown app' });
    return;
  }
  const key = `${pool.dir}\n${id}`;
  if (restarting.has(key)) {
    res.status(409).json({ error: `${target.name} is already restarting or stopping` });
    return;
  }
  restarting.add(key);
  try {
    if (
      id === TERMINAL_APP?.id &&
      (await refuseLiveTerminals(req, res, [pool], `${target.name} has live terminals`, op !== 'stop'))
    )
      return;
    console.log(`[${id}] ${op} asked for by the hub page`);
    if (op === 'stop') {
      await stopApp(pool, target);
      res.json({ ok: true });
    } else if (await restartApp(pool, target)) res.json({ ok: true });
    else res.status(503).json({ error: `${target.name} did not start` });
  } finally {
    restarting.delete(key);
  }
});

// An op on one of an app's launcher rows, sent to `<items path>/<item id>/<op>` on that app.
app.post(`/api/apps/:id/items/:item/:op(${ITEM_OPS.join('|')})`, async (req, res) => {
  const { id, item, op } = req.params;
  const target = ENABLED_APPS.find((a) => a.id === id);
  const itemsPath = target?.launcher.items;
  if (!itemsPath) {
    res.status(404).json({ error: 'Unknown app or app with no launcher items' });
    return;
  }
  const dir = req.dir;
  const port = await waitForPort(dir, id, Date.now() + API_PORT_WAIT_MS);
  if (!port) {
    res.status(503).json({ error: `${target.name} ${noPortReason(dir, id).headline}` });
    return;
  }
  console.log(`[${id}] ${op} ${item} asked for by the hub page`);
  try {
    const upstream = await fetch(`http://127.0.0.1:${port}${itemsPath}/${encodeURIComponent(item)}/${op}`, {
      method: 'POST',
      signal: AbortSignal.timeout(ITEM_OP_TIMEOUT_MS),
    });
    const body = await upstream.json().catch(() => ({}));
    res.status(upstream.status).json(body);
  } catch (err) {
    res.status(502).json({ error: `${target.name} unavailable: ${err.message}` });
  }
});

// The launcher's `+` list (lib/addon-picker.js and lib/hub-extensions.js), loaded on its first use.
const BOARD_APP = 'kanban';
const ADDON_SESSION_TIMEOUT_MS = 10_000;
let plusList = null;

async function boardPort(dir) {
  if (!ENABLED_APPS.some((a) => a.id === BOARD_APP))
    throw httpError(503, 'Kanban is off in the hub, so there is no board for add-ons');
  const port = await waitForPort(dir, BOARD_APP, Date.now() + API_PORT_WAIT_MS);
  if (!port) throw httpError(503, `Kanban ${noPortReason(dir, BOARD_APP).headline}`);
  return port;
}

async function callBoard(dir, method, url, body) {
  const port = await boardPort(dir);
  let upstream;
  try {
    upstream = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(ADDON_SESSION_TIMEOUT_MS),
    });
  } catch (err) {
    throw httpError(502, `Kanban unavailable: ${err.message}`);
  }
  const data = await upstream.json().catch(() => null);
  if (!upstream.ok || !data) {
    const old = upstream.status === 404 && !data;
    throw httpError(
      old ? 501 : upstream.status,
      old
        ? 'This Kanban has no add-on picker. Update it, then restart the hub'
        : (data?.error ?? `Kanban responded ${upstream.status}`),
    );
  }
  return data;
}

// `ext` prints, asks and blocks, so it runs in a child. An add to a session or a project goes through the board of this dir.
async function runExtChild(args, { dir, scope }) {
  const env = claudeEnv(dir);
  // Kanban takes a call from inside a session as the agent's, and this one is the user's.
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.PREVIEW_SESSION;
  if (scope !== 'global') env.CCK_URL = `http://127.0.0.1:${await boardPort(dir)}`;
  return runHub(args, env);
}

// The files of a running app go with it, so it stops first. The terminal's app keeps running until the
// restart, which asks about live terminals.
async function stopRemovedApp(id) {
  const target = ENABLED_APPS.find((a) => a.id === id && a.id !== TERMINAL_APP?.id);
  if (!target) return;
  const running = [...pools.values()].filter((p) => p.children.has(id));
  removedApps.set(id, running);
  await Promise.all(running.map((p) => stopApp(p, target)));
}

async function startRemovedApp(id) {
  const stopped = removedApps.get(id);
  if (!removedApps.delete(id)) return;
  const target = ENABLED_APPS.find((a) => a.id === id);
  await Promise.all(stopped.map((p) => restartApp(p, target)));
}

function toolPlugins(dir) {
  const check = pluginChecker(dir);
  return (id) => {
    const plugin = ENABLED_APPS.find((a) => a.id === id)?.plugin;
    return plugin ? check(plugin).state : null;
  };
}

function getPlusList() {
  if (plusList) return plusList;
  const { createExtCatalog } = require('./lib/ext-catalog');
  const { createAddonPicker } = require('./lib/addon-picker');
  const { createHubExtensions } = require('./lib/hub-extensions');
  const { localExtensions } = require('./lib/ext');
  const readConfig = readSavedConfig;
  const local = () => localExtensions(readConfig(), HUB_DIR);
  const catalog = createExtCatalog({ run: runExtChild, local, registry: process.env.CLAUDE_HUB_REGISTRY || undefined });
  const addons = createAddonPicker({ hubDir: HUB_DIR, readConfig, board: callBoard, catalog });
  const hub = createHubExtensions({
    hubDir: HUB_DIR,
    readConfig,
    started: STARTED_CONFIG,
    modsOff: MODS_OFF,
    idleMods: new Set(MODS.filter((m) => !Object.keys(m.targets).length && !m.themes.length).map((m) => m.id)),
    catalog,
    run: runExtChild,
    toolPlugins,
    addonUsage: addons.usage,
    stopApp: stopRemovedApp,
    startApp: startRemovedApp,
  });
  plusList = { catalog, addons, hub };
  return plusList;
}

// With Kanban off or not answering, the rows for the hub still show.
async function listPlus({ dir, session, wait }) {
  const { catalog, addons, hub } = getPlusList();
  const found = catalog.list(wait);
  const forSession = addons.list({ dir, session, wait, found }).catch((err) => {
    if (err.status === 400) throw err;
    return { addons: [], boardError: err.message };
  });
  const [reg, rows] = await Promise.all([found, forSession]);
  return {
    registry: reg.state,
    ...(reg.error && { registryError: reg.error }),
    ...rows,
    ...hub.list({ dir, list: reg.list }),
  };
}

const oneInstall = (job) => withSetupLock(() => job(getPlusList()));

async function plusRoute(res, job) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    res.json(await job());
  } catch (err) {
    res.status(err.status ?? 500).json(err.body ?? { error: err.message });
  }
}

const queryText = (v) => (typeof v === 'string' && v ? v : null);

const confirmed = (req) => req.query.confirm === '1';

app.get('/api/addons', (req, res) =>
  plusRoute(res, () =>
    listPlus({ dir: req.dir, session: queryText(req.query.session), wait: req.query.registry === '1' }),
  ),
);

app.post('/api/addons', (req, res) =>
  plusRoute(res, () => {
    const { ref, scope, session, project, confirm, shown, set } = req.body ?? {};
    return oneInstall(({ addons }) => addons.add({ dir: req.dir, ref, scope, session, project, confirm, shown, set }));
  }),
);

app.delete('/api/addons/:id', (req, res) =>
  plusRoute(res, () =>
    getPlusList().addons.remove({
      dir: req.dir,
      session: queryText(req.query.session),
      id: req.params.id,
      confirm: confirmed(req),
    }),
  ),
);

app.post('/api/extensions', (req, res) =>
  plusRoute(res, () => {
    const { id, shown } = req.body ?? {};
    return oneInstall(({ hub }) => hub.install({ dir: req.dir, id, shown }));
  }),
);

app.delete('/api/extensions/:id', (req, res) =>
  plusRoute(res, () =>
    oneInstall(({ hub }) => hub.remove({ dir: req.dir, id: req.params.id, confirm: confirmed(req) })),
  ),
);

const BLOCKS_TIMEOUT_MS = 2000;

// What the terminal app can open as a tab, for the `+` list. That list does not wait for it, so each failure is no blocks.
app.get('/api/terminal/blocks', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const route = TERMINAL.enabled && TERMINAL_APP.provides.terminal.blocks;
  res.json(cleanBlocks(route && (await appJson(pools.get(req.dir), TERMINAL_APP.id, route, BLOCKS_TIMEOUT_MS))));
});

// Project list for the switcher palette, proxied from the app that provides `projects`. The port is
// read per request because the provider's real port is only known once its banner has been scraped
// (see spawnApp).
app.get('/api/projects', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const dir = req.dir;
  if (!PROJECTS_APP) {
    res.status(503).json({ error: 'no enabled app provides projects' });
    return;
  }
  const { id } = PROJECTS_APP;
  // Waits like the proxy does, so the palette is not the one thing that hard-fails during a restart.
  const port = await waitForPort(dir, id, Date.now() + API_PORT_WAIT_MS);
  if (!port) {
    res.status(503).json({ error: `${id} is starting` });
    return;
  }
  try {
    // 127.0.0.1, not localhost — Node's verbatim DNS ordering tries ::1 first on Windows.
    const upstream = await fetch(`http://127.0.0.1:${port}${PROJECTS_APP.provides.projects.path}`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!upstream.ok) {
      res.status(502).json({ error: `${id} responded ${upstream.status}` });
      return;
    }
    res.json(await upstream.json());
  } catch (err) {
    // Soft-fail so the palette still opens and offers literal-path entry.
    res.status(502).json({ error: `${id} unavailable: ${err.message}` });
  }
});

// Voice control, off unless config.json has voice.enabled; lib/voice loads only then.
const voice = hubConfig.voice?.enabled === true ? loadVoice() : null;

function loadVoice() {
  try {
    const active = () => listedDir(voiceDir) ?? hubConfig.activeConfigDir;
    const ctx = () => ({
      apps: appsConfig(active()),
      actions: ACTIONS,
      configDir: active() && active() !== defaultConfigDir ? active() : null,
    });
    return require('./lib/voice').createVoice(hubConfig.voice, ctx);
  } catch (err) {
    console.log(`Voice is off: ${err.message}`);
    return null;
  }
}

// The dir of the window that last held the voice key: one key is held at a time.
let voiceDir = null;
const heldOn = (req) => {
  voiceDir = req.dir;
  return typeof req.query.app === 'string' ? req.query.app : undefined;
};

// The browser provider: the page posts the recognized text so far while the key is held, and the
// final text on release. It sits above /api/voice/:op, which would take "text" as an op.
app.post('/api/voice/text', express.json({ limit: '64kb' }), async (req, res) => {
  if (!voice) return res.status(404).json({ error: 'voice is off' });
  if (typeof req.body?.text !== 'string') return res.status(400).json({ error: 'text is required' });
  res.json(await voice.text(req.body.text, req.body.final === true, heldOn(req)));
});

app.post('/api/voice/:op', async (req, res) => {
  if (!voice) return res.status(404).json({ error: 'voice is off' });
  const { op } = req.params;
  if (!['start', 'stop', 'dictate', 'cancel'].includes(op)) return res.status(404).json({ error: 'unknown op' });
  const r = await voice[op](heldOn(req));
  res.status(r.ok ? 200 : 502).json(r);
});

// Live speech: the page sends mic audio while the key is held, about 5 posts a second, and each
// answer carries the text so far. 501 sends the page back to /api/voice/start and /stop.
app.post(
  '/api/voice/stream/:op',
  express.raw({ type: 'application/octet-stream', limit: '256kb' }),
  async (req, res) => {
    if (!voice) return res.status(404).json({ error: 'voice is off' });
    const { op } = req.params;
    if (!['start', 'audio', 'finish', 'cancel'].includes(op)) return res.status(404).json({ error: 'unknown op' });
    if (op === 'audio' && !Buffer.isBuffer(req.body)) return res.status(400).json({ error: 'audio is required' });
    const r = await voice.stream[op](req.body, heldOn(req));
    res.status(r.ok ? 200 : r.unsupported ? 501 : 502).json(r);
  },
);

// The tray stops the hub through this rather than taskkill, so the children and hub.json are cleaned up.
app.post('/api/shutdown', (req, res) => {
  console.log('Shutdown asked for over the API');
  res.on('finish', () => shutdown({ restart: req.body?.restart === true }));
  res.json({ ok: true });
});

// The new hub starts first and waits for this pid to exit, so it gets the same ports.
app.post('/api/restart', async (req, res) => {
  if (shuttingDown) return res.status(409).json({ error: 'The hub is already stopping' });
  if (await refuseLiveTerminals(req, res, [...pools.values()], 'The hub has live terminals', true)) return;
  const args = process.argv.slice(1).filter((a) => a !== '--open' && a !== '--show-token');
  if (!args.includes('--detached')) args.push('--detached');
  let child;
  try {
    // Detached, or libuv's job object kills it with this process on Windows. A detached hub has no
    // console, so every console program it starts must pass windowsHide or it opens a window.
    child = spawn(process.execPath, [...process.execArgv, ...args], {
      detached: true,
      stdio: restartStdio(HUB_DIR),
      windowsHide: true,
      env: { ...process.env, CLAUDE_HUB_RESTART_PID: String(process.pid) },
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
  child.unref();
  console.log(`Restart asked for over the API; the new hub is pid ${child.pid}`);
  // The tray polls hub.json for a live pid: with no record in the gap, it would say the hub stopped.
  writeRecord(HUB_DIR, hubPort, child.pid);
  res.on('finish', () => shutdown({ restart: true }));
  res.json({ ok: true });
});

// List-picked project paths skip this: they are byte-exact copies of what kanban reported.
app.get('/api/resolve-path', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const r = resolveDir(req.query.path);
  if (r.error) res.status(r.status).json({ error: r.error });
  else res.json({ path: r.path });
});

const SDK_SRC = path.join(__dirname, 'packages', 'claude-hub-sdk', 'src');
for (const file of ['keys.js', 'motion.js'])
  app.get(`/sdk/${file}`, (_req, res) => res.sendFile(path.join(SDK_SRC, file)));
// Public like the rest of the page's styles. Only the files a manifest lists are served.
const HUB_MOD_ASSETS = modAssets(MODS, 'hub');
const HUB_MOD_CSS = HUB_MOD_ASSETS.css.map((u) => `@import url("${u}");`).join('\n');
app.get('/mods/hub.css', (_req, res) => res.type('css').set('Cache-Control', 'no-cache').send(HUB_MOD_CSS));
app.get('/mods/hub.js', (_req, res) =>
  res
    .type('js')
    .set('Cache-Control', 'no-cache')
    .send(hubModScript(HUB_MOD_ASSETS, modSettings(MODS, 'hub', modValues))),
);
app.get('/mods/:id/*', (req, res, next) => {
  const abs = HUB_MOD_ASSETS.files.get(`/${req.params.id}/${req.params[0]}`);
  if (!abs) return next();
  res.sendFile(abs, { maxAge: '1y', immutable: true });
});
// With no hub mod, or under ?nomods, the page leaves out the mod tags: no two extra requests, and
// no render-blocking stylesheet that safe mode would paint before app.js removes it.
const HUB_PAGE = path.join(__dirname, 'public', 'index.html');
const HUB_HAS_MODS = HUB_MOD_ASSETS.css.length > 0 || HUB_MOD_ASSETS.js.length > 0;
const MOD_TAGS = ['<link rel="stylesheet" href="/mods/hub.css">', '<script src="/mods/hub.js"></script>'];
app.get(['/', '/index.html'], (req, res, next) => {
  if (HUB_HAS_MODS && req.query.nomods === undefined) return next();
  const html = MOD_TAGS.reduce((page, tag) => page.replace(tag, ''), fs.readFileSync(HUB_PAGE, 'utf8'));
  res.type('html').set('Cache-Control', 'no-cache').send(html);
});
const PAGE_MANIFEST = pageManifest(ENABLED_APPS, ACTIONS);
app.get('/manifest.json', (_req, res) => res.set('Cache-Control', 'no-cache').json(PAGE_MANIFEST));
app.use(express.static(path.join(__dirname, 'public')));

// A dir with kept terminals starts too: its provider shows them, and a stop ends them through it.
async function startPools() {
  if (!TERMINAL.enabled) {
    for (const dir of hubConfig.configDirs) {
      for (const t of readKept(keptFile(HUB_DIR, dir)))
        console.log(`Terminal ${t.id} may still run in ${t.cwd}: turn the embedded terminal on to see or end it`);
    }
  }
  const kept = hubConfig.configDirs.filter((dir) => dir !== hubConfig.activeConfigDir && hasKept(dir));
  for (const dir of [hubConfig.activeConfigDir, ...kept]) await ensurePool(dir);
}

// Children get HUB_URL at spawn and trust only that origin, so the first pool waits for the port
// the hub actually bound: HUB_PORT may be busy and fall back to a random one.
const onReady = (actual) => {
  hubPort = actual;
  writeRecord(HUB_DIR, actual);
  startPools();
  updateCheck.refresh();
  setInterval(checkPortHealth, HEALTH_INTERVAL_MS).unref();
  printBanner(actual);
  hideLoggedToken(HUB_DIR, HUB_TOKEN);
  if (process.argv.includes('--open')) {
    import('open').then((m) => m.default(accessUrl(actual)));
  }
};

// One hub per hub dir: a second one would overwrite hub.json, and the first would run unseen.
// A tray flag's command is still running here and exits on its own.
async function waitForExit(pid, ms = 15_000) {
  if (!pid) return;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

if (!TRAY_FLAG) {
  const restartedFrom = Number(process.env.CLAUDE_HUB_RESTART_PID);
  delete process.env.CLAUDE_HUB_RESTART_PID;
  waitForExit(restartedFrom)
    .then(() => liveHub(HUB_DIR, HUB_TOKEN))
    .then((running) => {
      if (!running) {
        if (!process.argv.includes('--detached')) watchStdin();
        listenProxies();
        listenWithFallback(app, HUB_PORT, onReady, '');
        return;
      }
      printUrl(`Claude Code Hub already runs for ${HUB_DIR} at`, running.port);
      if (process.argv.includes('--open')) {
        import('open').then((m) => m.default(accessUrl(running.port))).finally(() => process.exit(0));
      } else {
        process.exit(0);
      }
    });
}

function accessUrl(port) {
  return `http://localhost:${port}/?token=${HUB_TOKEN}`;
}

function printUrl(line, port) {
  const show = process.argv.includes('--show-token') || require('tty').isatty(1);
  console.log(printedUrl(line, accessUrl(port), { show, tokenFile: HUB_TOKEN_FILE }));
}

function printBanner(port) {
  printUrl('Claude Code Hub running at', port);
  const warning = net.exposureWarning();
  if (warning) console.log(warning);
  console.log('Type "q" or "exit" to stop the server');
}
