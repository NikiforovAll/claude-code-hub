'use strict';

const { execFileSync, execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { HUB_MARKETPLACE: MARKETPLACE, HUB_ROOT, selectApps, appRoot, hubMarketPlugin, readApp } = require('./apps');
const { readConfig, writeConfigFile } = require('./hub-config');
const { bundledVersion, isDefaultConfigDir, pluginRecords, userEntry } = require('./plugin-status');

const PLUGIN_SRC = path.join(__dirname, '..', 'plugin');
const PLUGIN_ID = `claude-code-hub@${MARKETPLACE}`;
const HUB_PLUGIN = {
  id: PLUGIN_ID,
  bundled: bundledVersion(path.join(PLUGIN_SRC, 'plugins', 'claude-code-hub')),
  install: 'claude-code-hub --install',
};

// Claude Code keeps .claude.json beside ~/.claude when CLAUDE_CONFIG_DIR is unset but inside the
// dir when it is set, so the default dir must stay unset rather than be spelled out.
function claudeEnv(configDir) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir };
  if (isDefaultConfigDir(configDir)) delete env.CLAUDE_CONFIG_DIR;
  return env;
}

// `idempotent` when the output names an ok pattern, on exit 0 too: some commands report "already" and succeed.
function run(cmd, env, okPatterns = []) {
  const matches = (text) => okPatterns.some((p) => text.toLowerCase().includes(p));
  try {
    const output = execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env }).trim();
    return { ok: true, idempotent: matches(output), output };
  } catch (e) {
    const error = e.stderr?.trim() || e.stdout?.trim() || e.message;
    if (matches(error)) return { ok: true, idempotent: true, output: '' };
    return { ok: false, error };
  }
}

// `run` for a program and its arguments, with no shell to read them.
function runFile(file, args, env) {
  try {
    return { ok: true, idempotent: false, output: execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env }).trim() };
  } catch (e) {
    return { ok: false, error: e.stderr?.trim() || e.stdout?.trim() || e.message };
  }
}

// Deletes files but never directories: on Windows a running Claude Code process holds handles on
// the registered marketplace dirs, so removing one fails EPERM and leaves the copy half gone.
function clearFiles(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) clearFiles(target);
    else fs.rmSync(target, { force: true });
  }
}

function report(label, result, idempotentText) {
  if (result.ok) console.log(`  ${label}: ${result.idempotent ? idempotentText : 'done'}`);
  else console.log(`  ${label}: failed\n    ${result.error.split('\n').join('\n    ')}`);
  return result.ok;
}

function hasClaude(env, exec = run) {
  if (exec('claude --version', env).ok) return true;
  console.log('  claude CLI not found. Install Claude Code first.');
  return false;
}

function registerMarketplace({ marketplaceDir, marketplace, env, exec = run }) {
  const ok = report('Register marketplace', exec(`claude plugin marketplace add "${marketplaceDir}"`, env, ['already']), 'already registered');
  // Claude caches the marketplace manifest, so a re-copied plugin stays invisible until refreshed.
  return report('Refresh marketplace', exec(`claude plugin marketplace update ${marketplace}`, env)) && ok;
}

function removePlugin({ pluginId, env, exec = run }) {
  return report('Remove plugin', exec(`claude plugin uninstall ${pluginId}`, env, ['not found', 'not installed']), 'not installed');
}

function installPlugin(args) {
  const { pluginId, env, exec = run } = args;
  let ok = registerMarketplace(args);
  const install = exec(`claude plugin install ${pluginId}`, env, ['already installed']);
  ok = report('Install plugin', install, 'already installed') && ok;
  // `install` exits 0 on a plugin that is present and keeps the cached old version; `update` loads the new copy.
  if (install.idempotent) {
    ok = report('Update plugin', exec(`claude plugin update ${pluginId}`, env, ['already at the latest']), 'already at the latest version') && ok;
  }
  return ok;
}

// `update` keeps the cached copy while the version is unchanged; uninstall and install copy the plugin again.
function reinstallPlugin(args) {
  const { pluginId, env, exec = run } = args;
  let ok = registerMarketplace(args);
  ok = removePlugin(args) && ok;
  return report('Install plugin', exec(`claude plugin install ${pluginId}`, env)) && ok;
}

// The marketplace stays while another plugin from it is installed: the claude CLI removes those with it.
function removeMarketplace({ marketplace, configDir, env, exec = run }) {
  const { installs } = pluginRecords(configDir);
  if (Object.keys(installs).some((id) => id.endsWith(`@${marketplace}`))) {
    console.log('  Remove marketplace: kept, it has other installed plugins');
    return true;
  }
  return report('Remove marketplace', exec(`claude plugin marketplace remove ${marketplace}`, env, ['not found', 'not configured']), 'not registered');
}

function uninstallPlugin(args) {
  const plugin = removePlugin(args);
  const marketplace = removeMarketplace(args);
  return removeOldPlugin(args) && marketplace && plugin;
}

const marketplaceOf = (pluginId) => pluginId.slice(pluginId.indexOf('@') + 1);

// Takes away the install under the old id `was`, and its marketplace. Does nothing when neither is there.
function removeOldPlugin({ was, ...args }) {
  if (!was) return true;
  const { installs, marketplaces } = pluginRecords(args.configDir);
  const marketplace = marketplaceOf(was);
  if (userEntry(installs, was) && !removePlugin({ ...args, pluginId: was })) return false;
  return !marketplaces[marketplace] || removeMarketplace({ ...args, marketplace });
}

// Installs a plugin of the hub's marketplace, then takes away the one under its old id. A plugin that was off stays off.
function installHubPlugin({ hubDir, ...args }) {
  const { pluginId, was, configDir, env, exec = run } = args;
  const { installs, enabled } = pluginRecords(configDir);
  const off = !userEntry(installs, pluginId) && userEntry(installs, was) && enabled[was] === false;
  writeMarketplace(hubDir);
  if (!installPlugin(args)) return false;
  if (off && !report('Keep plugin off', exec(`claude plugin disable ${pluginId} --scope user`, env, ['already disabled']), 'already off')) return false;
  return removeOldPlugin(args);
}

const marketplaceDir = (hubDir) => path.join(hubDir, 'plugin');

// One copy of the marketplace in the hub dir; each config dir registers that copy. It lists the hub's plugin and the
// optional plugins of the built-in apps, installed or not, so a run for one config dir takes nothing from another.
function writeMarketplace(hubDir) {
  const dest = marketplaceDir(hubDir);
  const plugins = [];
  for (const app of selectApps(readConfig(hubDir).config.apps, hubDir, { includeOff: true }).apps) {
    if (!app.optionalPlugin) continue;
    try {
      const plugin = hubMarketPlugin(app, readApp(appRoot(app, HUB_ROOT, require.resolve), app.id).plugin);
      if (plugin?.was) plugins.push({ name: plugin.id.slice(0, plugin.id.indexOf('@')), dir: plugin.dir });
    } catch (e) {
      console.error(`  ${e.message}`);
    }
  }
  const manifest = path.join('.claude-plugin', 'marketplace.json');
  const own = JSON.parse(fs.readFileSync(path.join(PLUGIN_SRC, manifest), 'utf8'));
  clearFiles(dest);
  fs.cpSync(PLUGIN_SRC, dest, { recursive: true });
  for (const { name, dir } of plugins) fs.cpSync(dir, path.join(dest, 'plugins', name), { recursive: true });
  writeConfigFile(path.join(dest, manifest), { ...own, plugins: [...own.plugins, ...plugins.map(({ name }) => ({ name, source: `./plugins/${name}` }))] });
  console.log('  Copy plugins: done');
  return dest;
}

function runInstall({ hubDir, configDir }) {
  const env = claudeEnv(configDir);
  console.log(`\n  claude-code-hub plugin install\n  Config dir: ${configDir}\n  Plugin copy: ${marketplaceDir(hubDir)}\n`);

  if (!hasClaude(env)) return false;

  let dir;
  try {
    dir = writeMarketplace(hubDir);
  } catch (e) {
    console.error(`  ${e.message}`);
    return false;
  }
  const ok = installPlugin({ marketplaceDir: dir, marketplace: MARKETPLACE, pluginId: PLUGIN_ID, env });
  console.log(ok ? '\n  Done. Start a new Claude Code session to load the hub-builder skill.\n' : '\n  Install incomplete, see the errors above.\n');
  return ok;
}

// Keeps the plugin copy in the hub dir, because other config dirs can still point at it.
function runUninstall({ configDir }) {
  const env = claudeEnv(configDir);
  console.log(`\n  claude-code-hub plugin uninstall\n  Config dir: ${configDir}\n`);
  const ok = uninstallPlugin({ marketplace: MARKETPLACE, pluginId: PLUGIN_ID, configDir, env });
  console.log(ok ? '\n  Done.\n' : '\n  Uninstall incomplete, see the errors above.\n');
  return ok;
}

module.exports = {
  runInstall,
  runUninstall,
  installPlugin,
  installHubPlugin,
  marketplaceDir,
  marketplaceOf,
  reinstallPlugin,
  uninstallPlugin,
  removePlugin,
  removeMarketplace,
  removeOldPlugin,
  hasClaude,
  report,
  run,
  runFile,
  claudeEnv,
  HUB_PLUGIN,
};
