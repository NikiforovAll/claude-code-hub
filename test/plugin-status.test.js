const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pluginChecker, bundledVersion } = require('../lib/plugin-status');

const pluginStatus = (dir, plugin) => pluginChecker(dir)(plugin);

describe('pluginChecker', () => {
  let dir;
  let plugin;
  const write = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  };
  const install = (...entries) =>
    write(path.join(dir, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'x@y': entries } });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-plugin-'));
    write(path.join(dir, 'shipped', '.claude-plugin', 'plugin.json'), { version: '1.0.0' });
    plugin = { id: 'x@y', bundled: bundledVersion(path.join(dir, 'shipped')), install: 'x --install' };
  });

  it('reads the shipped version from the plugin folder', () => {
    assert.equal(plugin.bundled, '1.0.0');
    assert.equal(bundledVersion(path.join(dir, 'none')), null);
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('is missing when the config dir has no install of it', () => {
    const s = pluginStatus(dir, plugin);
    assert.equal(s.state, 'missing');
    assert.equal(s.installed, null);
    assert.equal(s.installCommand, `x --install --dir "${dir}"`);
  });

  it('is ok when the user-scope install is the shipped version', () => {
    install({ scope: 'project', version: '0.1.0' }, { scope: 'user', version: '1.0.0' });
    assert.deepEqual(pluginStatus(dir, plugin), {
      id: 'x@y',
      bundled: '1.0.0',
      installed: '1.0.0',
      state: 'ok',
      installCommand: `x --install --dir "${dir}"`,
    });
  });

  it('is a mismatch when another version is installed', () => {
    install({ scope: 'user', version: '0.9.0' });
    assert.equal(pluginStatus(dir, plugin).state, 'mismatch');
  });

  it('is disabled when settings turn it off', () => {
    install({ scope: 'user', version: '0.9.0' });
    write(path.join(dir, 'settings.json'), { enabledPlugins: { 'x@y': false } });
    assert.equal(pluginStatus(dir, plugin).state, 'disabled');
  });

  describe('of a plugin that moved to another marketplace', () => {
    const records = (plugins, enabledPlugins = {}) => {
      const entries = Object.entries(plugins).map(([id, version]) => [id, [{ scope: 'user', version }]]);
      write(path.join(dir, 'plugins', 'installed_plugins.json'), { version: 2, plugins: Object.fromEntries(entries) });
      write(path.join(dir, 'settings.json'), { enabledPlugins });
      const { state, moved = false } = pluginStatus(dir, { ...plugin, was: 'x@old' });
      return [state, moved];
    };

    it('is a mismatch while the old one is installed, also next to the new one', () => {
      assert.deepEqual(records({ 'x@old': '1.0.0' }), ['mismatch', true]);
      assert.deepEqual(records({ 'x@old': '1.0.0', 'x@y': '1.0.0' }), ['mismatch', true]);
      assert.deepEqual(records({ 'x@y': '1.0.0' }), ['ok', false]);
      assert.deepEqual(records({}), ['missing', false]);
    });

    it('is disabled when the old one is off, unless the new one is there', () => {
      assert.deepEqual(records({ 'x@old': '1.0.0' }, { 'x@old': false }), ['disabled', true]);
      assert.deepEqual(records({ 'x@old': '1.0.0', 'x@y': '1.0.0' }, { 'x@old': false }), ['ok', false]);
    });
  });

  it('leaves out --dir for ~/.claude', () => {
    assert.equal(pluginStatus(path.join(os.homedir(), '.claude'), plugin).installCommand, 'x --install');
  });
});
