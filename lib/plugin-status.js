'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isDefaultConfigDir(configDir) {
  return path.resolve(configDir) === path.resolve(os.homedir(), '.claude');
}

// --dir rather than CLAUDE_CONFIG_DIR=…, so the same line runs in bash, PowerShell and cmd.
function installCommand(base, configDir) {
  return isDefaultConfigDir(configDir) ? base : `${base} --dir "${configDir}"`;
}

// The version in the plugin.json under pluginDir, the folder an app or the hub ships its plugin in.
function bundledVersion(pluginDir) {
  return readJson(path.join(pluginDir, '.claude-plugin', 'plugin.json'))?.version ?? null;
}

// What the claude CLI has on record in a config dir: installs by plugin id, on or off by plugin id, and the
// marketplaces by name.
function pluginRecords(configDir) {
  return {
    installs: readJson(path.join(configDir, 'plugins', 'installed_plugins.json'))?.plugins ?? {},
    enabled: readJson(path.join(configDir, 'settings.json'))?.enabledPlugins ?? {},
    marketplaces: readJson(path.join(configDir, 'plugins', 'known_marketplaces.json')) ?? {},
  };
}

const entriesOf = (installs, id) => (Array.isArray(installs[id]) ? installs[id] : []);
const userEntry = (installs, id) => entriesOf(installs, id).find((e) => e?.scope === 'user');

// Reads the config dir once and gives a check for each plugin, {id, bundled, install, optional?, was?}. The claude CLI
// records installs in <config dir>/plugins/installed_plugins.json, one entry per scope; a user-scope
// entry wins, because the installers install at user scope. `moved` marks an install under the old id `was`: a
// mismatch until an install moves it, or disabled when it is off.
function pluginChecker(configDir) {
  const { installs, enabled } = pluginRecords(configDir);
  return ({ id, bundled, install, optional, was }) => {
    const current = userEntry(installs, id) ?? entriesOf(installs, id)[0];
    const old = was && userEntry(installs, was);
    const moved = !!old && !(current && enabled[was] === false);
    const entry = moved ? old : current;
    const installed = typeof entry?.version === 'string' ? entry.version : null;
    let state = 'ok';
    if (!installed) state = 'missing';
    else if (enabled[moved ? was : id] === false) state = 'disabled';
    else if (moved || (bundled && installed !== bundled)) state = 'mismatch';
    return { id, bundled, installed, state, installCommand: installCommand(install, configDir), ...(optional && { optional }), ...(moved && { moved }) };
  };
}

module.exports = { readJson, pluginChecker, pluginRecords, userEntry, bundledVersion, isDefaultConfigDir };
