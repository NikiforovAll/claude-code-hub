'use strict';

const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { promisify } = require('node:util');
const { version } = require('../package.json');
const { isContained } = require('./contain');
const { httpError } = require('./http-error');
const { liveHub } = require('./hub-record');
const { readJson } = require('./plugin-status');

const ROOT = path.join(__dirname, '..');
const TRAY_SRC = path.join(ROOT, 'tray');
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const LAUNCH_AGENTS = path.join(os.homedir(), 'Library', 'LaunchAgents');
const TRAY_START_MS = 20_000;
const TRAY_POLL_MS = 250;

// The hub page runs these too, so they must not block the hub's event loop. Tests replace them.
const SYSTEM = {
  run: promisify(execFile),
  launch: (command, args) =>
    new Promise((resolve, reject) => {
      const child = spawn(command, args, { detached: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    }),
};
const reason = (err) => (err.stderr || err.message).trim();

function dirHash(hubDir) {
  return crypto.createHash('sha1').update(path.resolve(hubDir).toLowerCase()).digest('hex').slice(0, 8);
}

// One Run value and one tray per hub dir, so a test hub never replaces the real autostart.
function runValue(hubDir) {
  return `ClaudeCodeHub-${dirHash(hubDir)}`;
}

function launchAgentLabel(hubDir) {
  return `com.claude-code-hub.tray.${dirHash(hubDir)}`;
}

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// AbandonProcessGroup: launchd kills what is left in a job's process group when the job exits,
// and the hub that the tray started is in it.
function launchAgentPlist({ label, script }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/osascript</string>
    <string>-l</string>
    <string>JavaScript</string>
    <string>${xml(script)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>AbandonProcessGroup</key>
  <true/>
</dict>
</plist>
`;
}

// An installed app is bound to the origin it was installed from, and its shortcut does not record
// it, so the tray opens the app only when the hub runs on the port the app is assumed to serve.
function appConfig({ appId, port, defaultPort }) {
  return appId ? { id: appId, port } : { name: 'Claude Code Hub', port: defaultPort };
}

// A pid file outlives its process, and pids are reused, so the process must still be the tray.
// tray/mac/hub-tray.js makes the same check before it starts.
function windows(hubDir, { run, launch }) {
  const value = runValue(hubDir);
  const launcher = path.join(hubDir, 'tray', 'launch.vbs');
  return {
    area: 'notification area',
    blockedHint: 'PowerShell scripts may be blocked on this computer.',
    async check() {
      try {
        await run('where', ['powershell.exe'], { windowsHide: true });
      } catch {
        throw new Error('The tray needs PowerShell, and this computer has no powershell.exe on its PATH.');
      }
    },
    prepare: async () => ({ runValue: value }),
    async trayAlive(pid) {
      const { stdout } = await run('tasklist', ['/fi', `PID eq ${pid}`, '/fo', 'csv', '/nh'], { windowsHide: true });
      return stdout.toLowerCase().startsWith('"powershell.exe"');
    },
    async autostartName() {
      try {
        await run('reg', ['query', RUN_KEY, '/v', value], { windowsHide: true });
        return value;
      } catch {
        return null;
      }
    },
    addAutostart: () =>
      run('reg', ['add', RUN_KEY, '/v', value, '/t', 'REG_SZ', '/d', `wscript.exe "${launcher}"`, '/f'], { windowsHide: true }),
    async removeAutostart() {
      if (!(await this.autostartName())) return false;
      await run('reg', ['delete', RUN_KEY, '/v', value, '/f'], { windowsHide: true });
      return true;
    },
    start: () => launch('wscript.exe', [launcher]),
  };
}

function macos(hubDir, { run, launch }, launchAgentsDir) {
  const label = launchAgentLabel(hubDir);
  const plist = path.join(launchAgentsDir, `${label}.plist`);
  const launcher = path.join(hubDir, 'tray', 'mac', 'hub-tray.js');
  const trayPlist = path.join(hubDir, 'tray', 'mac', 'autostart.plist');
  return {
    area: 'menu bar',
    blockedHint: `See tray.log in ${hubDir}.`,
    check: async () => {},
    async prepare() {
      await fs.promises.writeFile(trayPlist, launchAgentPlist({ label, script: launcher }));
      return { launchAgent: plist, path: process.env.PATH };
    },
    async trayAlive(pid) {
      try {
        return (await run('ps', ['-p', String(pid), '-o', 'command='])).stdout.includes('hub-tray.js');
      } catch {
        return false;
      }
    },
    autostartName: async () => (fs.existsSync(plist) ? label : null),
    async addAutostart() {
      await fs.promises.mkdir(launchAgentsDir, { recursive: true });
      await fs.promises.copyFile(trayPlist, plist);
    },
    async removeAutostart() {
      if (!fs.existsSync(plist)) return false;
      await fs.promises.rm(plist);
      return true;
    },
    start: () => launch('/usr/bin/osascript', ['-l', 'JavaScript', launcher]),
  };
}

// The Run key and the tray start from this copy, never from the package: an npx cache path can vanish.
async function copyTray(plat, { hubDir, port, app }) {
  const dest = path.join(hubDir, 'tray');
  await fs.promises.rm(dest, { recursive: true, force: true });
  await fs.promises.cp(TRAY_SRC, dest, { recursive: true });
  const config = {
    port,
    app,
    version,
    serverJs: path.join(ROOT, 'server.js'),
    node: process.execPath,
    ...(await plat.prepare()),
  };
  await fs.promises.writeFile(path.join(dest, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  return dest;
}

async function trayPid(plat, hubDir) {
  let pid = null;
  try {
    pid = Number.parseInt(fs.readFileSync(path.join(hubDir, 'tray.pid'), 'utf8'), 10);
  } catch {}
  return Number.isInteger(pid) && (await plat.trayAlive(pid)) ? pid : null;
}

const PLATFORMS = new Map([
  ['win32', windows],
  ['darwin', macos],
]);

function platformOf({ hubDir, platform = process.platform, launchAgentsDir = LAUNCH_AGENTS, system = SYSTEM }) {
  return PLATFORMS.get(platform)?.(hubDir, system, launchAgentsDir) ?? null;
}

const canAutostart = (platform = process.platform) => PLATFORMS.has(platform);

// npx, pnpm dlx and bunx run a package from a cache or a temp folder that is cleaned up later.
function temporaryInstall(root = ROOT, tmp = os.tmpdir()) {
  return /[\\/](_npx|pnpm[^\\/]*[\\/]dlx|bunx-[^\\/]*)[\\/]/.test(root) || isContained(root, tmp);
}

const TEMPORARY =
  'This hub runs from a temporary folder (npx, for example), so its files can go away before you log on again. Run "npm i -g claude-code-hub", stop this hub, and start it with "claude-code-hub".';

// {supported, autostart, blocked} for the hub page. `blocked` says why it cannot be turned on.
async function autostartState(opts) {
  const plat = platformOf(opts);
  if (!plat) return { supported: false, autostart: false, blocked: null };
  return {
    supported: true,
    autostart: !!(await plat.autostartName()),
    blocked: temporaryInstall(opts.root) ? TEMPORARY : null,
  };
}

// Only an app id counts: without one the tray looks the app up by name.
function savedApp(hubDir) {
  const app = readJson(path.join(hubDir, 'tray', 'config.json'))?.app;
  return app?.id ? app : null;
}

async function startTray(plat, { hubDir, startMs = TRAY_START_MS }) {
  if ((await trayPid(plat, hubDir)) !== null) return;
  await fs.promises.rm(path.join(hubDir, 'tray.pid'), { force: true });
  await plat.start();
  const end = Date.now() + startMs;
  while ((await trayPid(plat, hubDir)) === null) {
    if (Date.now() >= end) throw new Error(`The tray did not start. ${plat.blockedHint}`);
    await sleep(TRAY_POLL_MS);
  }
}

// What --autostart and --no-autostart do, for the hub page: it waits for the tray, and takes the entry
// back when the tray does not start, so the setting never says On for a tray that cannot run.
async function setAutostart(on, opts) {
  const plat = platformOf(opts);
  if (!plat) throw httpError(409, 'The hub can start when you log on only on Windows and macOS.');
  if (!on) {
    try {
      await plat.removeAutostart();
    } catch (err) {
      throw httpError(500, `Could not turn it off: ${reason(err)}`);
    }
    return;
  }
  if (temporaryInstall(opts.root)) throw httpError(409, TEMPORARY);
  const { hubDir, port, appId, defaultPort } = opts;
  const app = (!appId && savedApp(hubDir)) || appConfig({ appId, port, defaultPort });
  const before = await plat.autostartName();
  try {
    await plat.check();
    await copyTray(plat, { hubDir, port, app });
    await plat.addAutostart();
    await startTray(plat, opts);
  } catch (err) {
    if (!before) await plat.removeAutostart().catch(() => {});
    throw httpError(500, `Could not turn it on: ${reason(err)}`);
  }
}

async function printStatus(plat, { hubDir, configDir }) {
  const [autostart, pid] = await Promise.all([plat.autostartName(), trayPid(plat, hubDir)]);
  let hub = null;
  try {
    hub = await liveHub(hubDir, fs.readFileSync(path.join(hubDir, 'token'), 'utf8').trim());
  } catch {}
  console.log(`  Hub dir: ${hubDir}`);
  console.log(`  Config dir: ${configDir}`);
  console.log(`  Autostart: ${autostart ? `on (${autostart})` : 'off'}`);
  console.log(`  Tray: ${pid !== null ? `running (pid ${pid})` : 'not running'}`);
  console.log(`  Hub: ${hub ? `running on port ${hub.port} (pid ${hub.pid})` : 'stopped'}`);
}

async function runTrayCommand({ flag, ...opts }) {
  const plat = platformOf(opts);
  if (!plat) {
    console.error(`  ${flag} works only on Windows and macOS.`);
    return false;
  }
  if (flag === '--tray-status') {
    await printStatus(plat, opts);
    return true;
  }
  if (flag === '--no-autostart') {
    console.log((await plat.removeAutostart()) ? '  Autostart: removed' : '  Autostart: not set');
    return true;
  }
  console.log(`  Tray copy: ${await copyTray(plat, { ...opts, app: appConfig(opts) })}`);
  if (flag === '--autostart') {
    await plat.addAutostart();
    console.log('  Autostart: on (starts at logon)');
  }
  await plat.start();
  console.log(`  Tray: started. Look for the hub icon in the ${plat.area}.`);
  return true;
}

module.exports = {
  runTrayCommand,
  canAutostart,
  autostartState,
  setAutostart,
  temporaryInstall,
  runValue,
  launchAgentLabel,
  launchAgentPlist,
  appConfig,
};
