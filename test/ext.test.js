const { describe, it, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { APPS } = require('../lib/apps');
const { runExt, installBuiltInPlugins } = require('../lib/ext');

const tmp = (prefix) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

describe('ext', () => {
  let root;
  let hubDir;
  let configDir;
  let commands;
  let results;
  let marketplaces;
  let out;

  const exec = (cmd) => {
    commands.push(cmd);
    if (cmd === 'claude plugin marketplace list --json') return { ok: true, output: JSON.stringify(marketplaces) };
    return results[cmd] ?? { ok: true, idempotent: false, output: '' };
  };
  const execFile = (file, args) => exec([file, ...args].map((a) => (path.isAbsolute(a) ? `"${a}"` : a)).join(' '));
  const registry = () => path.join(configDir, 'registry.json');
  const ctx = (more) => ({ hubDir, configDir: () => configDir, hubVersion: '1.11.0', nodeVersion: '22.13.0', exec, execFile, registry: registry(), ask: () => 'y', ...more });
  const ext = (...argv) => runExt(argv, ctx());
  const configFile = () => path.join(hubDir, 'config.json');
  const saved = () => JSON.parse(fs.readFileSync(configFile(), 'utf8'));
  // Without what an entry keeps of its parts, which `saved` has: the plugin and the config dirs.
  const config = () => {
    const bare = ({ plugin: _plugin, dirs: _dirs, ...entry }) => entry;
    return Object.fromEntries(Object.entries(saved()).map(([k, v]) => [k, ['apps', 'addons', 'mods'].includes(k) ? v.map(bare) : v]));
  };
  const manifest = (fields) => writeJson(path.join(root, 'hub-app.json'), { manifest: 1, id: 'probe', run: { entry: 'server.js' }, ...fields });
  const marketDir = (dir = root) => path.join(dir, 'plugin');
  const PLUGIN = { marketplace: 'plugin', name: 'probe' };
  const rawConfig = () => (fs.existsSync(configFile()) ? fs.readFileSync(configFile(), 'utf8') : null);
  const registerCmds = (dir) => [`claude plugin marketplace add "${marketDir(dir)}"`, 'claude plugin marketplace update probe-market'];
  const installCmds = (dir) => [
    'claude --version',
    'claude plugin marketplace list --json',
    ...registerCmds(dir),
    'claude plugin install probe@probe-market',
  ];
  const updateCmds = (dir) => [...installCmds(dir).slice(0, -1), 'claude plugin uninstall probe@probe-market', 'claude plugin install probe@probe-market'];
  const kanbanDir = () => path.join(configDir, 'kanban');
  const addonManifest = (fields) => {
    fs.rmSync(path.join(root, 'hub-app.json'), { force: true });
    writeJson(path.join(root, 'addon.json'), { manifest: 1, kind: 'addon', id: 'probe', url: 'http://localhost:4117/?cwd={cwd}', run: 'node server.js', requires: { apps: ['kanban'] }, ...fields });
    writeJson(path.join(kanbanDir(), 'package.json'), { name: 'claude-code-kanban', bin: { 'claude-code-kanban': 'server.js' } });
    writeJson(configFile(), { apps: [{ id: 'kanban', path: kanbanDir() }] });
  };
  const kanbanCmd = (args) => `"${process.execPath}" "${path.join(kanbanDir(), 'server.js')}" ${args}`;
  const dockAdd = (dir = root) => kanbanCmd(`addon add --manifest "${dir}" --global --offline`);
  const dockUpdate = () => `${dockAdd()} --existing`;
  const dockRm = () => kanbanCmd('addon rm --key probe --offline');

  beforeEach(() => {
    root = tmp('hub-ext-src-');
    hubDir = tmp('hub-ext-hub-');
    configDir = tmp('hub-ext-cfg-');
    commands = [];
    results = {};
    marketplaces = [];
    out = [];
    const capture = (...args) => out.push(args.join(' '));
    mock.method(console, 'log', capture);
    mock.method(console, 'error', capture);
    manifest({ plugin: PLUGIN });
    writeJson(path.join(marketDir(), '.claude-plugin', 'marketplace.json'), {
      name: 'probe-market',
      plugins: [{ name: 'probe', source: './plugins/probe' }],
    });
    writeJson(path.join(marketDir(), 'plugins', 'probe', '.claude-plugin', 'plugin.json'), { name: 'probe', version: '0.1.0' });
  });

  afterEach(() => {
    mock.restoreAll();
    for (const dir of [root, hubDir, configDir]) fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('feature', () => {
    const feature = (more) => runExt(['install', 'voice'], ctx({ platform: 'win32', toolChecks: { 'voice.hex': () => true }, ...more }));

    it('turns voice on, keeps the other keys, and turns it off again', () => {
      writeJson(configFile(), { apps: [{ id: 'kanban' }], voice: { provider: 'browser' } });
      assert.equal(feature(), true);
      assert.deepEqual(config().voice, { provider: 'browser', enabled: true });
      assert.equal(ext('remove', 'voice'), true);
      assert.deepEqual(config().voice, { provider: 'browser', enabled: false });
      assert.deepEqual(config().apps, [{ id: 'kanban' }]);
      assert.deepEqual(commands, []);
    });

    it('starts a new voice on the browser and says that it is online', () => {
      writeJson(configFile(), { apps: [{ id: 'kanban' }] });
      assert.equal(feature(), true);
      assert.deepEqual(config().voice, { enabled: true, provider: 'browser' });
      assert.match(out.join('\n'), /sends your voice recording to an online service/);
    });

    it('keeps a named provider, and leaves voice that is already on for the hub to settle', () => {
      writeJson(configFile(), { voice: { enabled: false, provider: 'hex', taskTitleModel: 'haiku' } });
      assert.equal(feature(), true);
      assert.deepEqual(config().voice, { enabled: true, provider: 'hex', taskTitleModel: 'haiku' });
      writeJson(configFile(), { voice: { enabled: true } });
      assert.equal(feature(), true);
      assert.deepEqual(config().voice, { enabled: true });
    });

    it('turns voice on without Hex, on any OS, and says what that means', () => {
      writeJson(configFile(), { apps: [{ id: 'kanban' }] });
      assert.equal(feature({ platform: 'linux', toolChecks: { 'voice.hex': () => false } }), true);
      assert.match(out.join('\n'), /Hex \(https:\/\/anoma\.ly\/hex\) is not installed\. Voice works without it/);
      assert.equal(config().voice.enabled, true);
    });

    it('previews voice with the note on the missing tool, and writes nothing', () => {
      writeJson(configFile(), { apps: [{ id: 'kanban' }] });
      const before = rawConfig();
      assert.equal(runExt(['install', 'voice', '--preview'], ctx({ toolChecks: { 'voice.hex': () => false } })), true);
      const about = JSON.parse(out.at(-1));
      assert.equal(about.kind, 'feature');
      assert.match(about.notes[0], /online service/);
      assert.match(about.notes[1], /is not installed/);
      assert.equal(rawConfig(), before);
    });

    it('refuses when a required tool is missing or Kanban is off, and writes nothing', () => {
      writeJson(configFile(), { apps: [{ id: 'kanban' }] });
      const features = path.join(root, 'features');
      const real = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'features', 'voice', 'feature.json'), 'utf8'));
      const tools = [{ name: 'Probe', check: 'probe', url: 'https://example.test' }];
      fs.mkdirSync(path.join(features, 'voice'), { recursive: true });
      writeJson(path.join(features, 'voice', 'feature.json'), { ...real, requires: { ...real.requires, os: ['win32'], tools } });
      assert.equal(feature({ features, toolChecks: { probe: () => false } }), false);
      assert.match(out.join('\n'), /install Probe \(https:\/\/example\.test\) first/);
      assert.equal(feature({ features, platform: 'linux', toolChecks: { probe: () => true } }), false);
      assert.match(out.join('\n'), /runs on Windows only/);
      writeJson(configFile(), { apps: [{ id: 'kanban', enabled: false }] });
      assert.equal(feature(), false);
      assert.match(out.join('\n'), /needs kanban enabled/);
      assert.equal(config().voice, undefined);
    });
  });

  it('links a folder: installs its plugin from there and writes an entry that points at it, with no copy', () => {
    writeJson(configFile(), { configDirs: ['C:/cfg'], keys: { 'hub.palette': null } });
    assert.equal(ext('install', root), true);
    assert.deepEqual(commands, installCmds());
    assert.deepEqual(config(), {
      configDirs: ['C:/cfg'],
      keys: { 'hub.palette': null },
      apps: [{ id: 'probe', path: root.replaceAll('\\', '/'), source: 'local' }],
    });
    assert.deepEqual(fs.readdirSync(hubDir), ['config.json']);
    assert.match(out.join('\n'), /Restart the hub/);
  });

  it('links an extension with no plugin without calling claude', () => {
    manifest({});
    assert.equal(ext('install', root), true);
    assert.deepEqual(commands, []);
    assert.equal(config().apps[0].id, 'probe');
  });

  it('accepts a marketplace already registered from the same folder', () => {
    marketplaces = [{ name: 'probe-market', source: 'directory', path: marketDir() }];
    assert.equal(ext('install', root), true);
  });

  for (const [what, setup, reason] of [
    ['a manifest that is not valid', () => manifest({ run: {} }), /hub-app.json: run.entry is missing/],
    ['a built-in id', () => manifest({ id: 'kanban' }), /it is the id of a built-in app/],
    ['an id that has an entry', () => writeJson(configFile(), { apps: [{ id: 'probe', path: 'x' }] }), /already has an entry for it/],
    ['a newer hub', () => manifest({ requires: { hub: '99.0.0' } }), /it needs hub 99\.0\.0, this hub is 1\.11\.0/],
    ['a newer Node', () => manifest({ requires: { node: '99.0.0' } }), /it needs Node 99\.0\.0/],
    [
      'an app that is off',
      () => {
        manifest({ requires: { apps: ['kanban', 'cost'] } });
        writeJson(configFile(), { apps: [{ id: 'kanban', enabled: false }] });
      },
      /it needs kanban enabled in the hub/,
    ],
    ['a plugin marketplace.json does not list', () => manifest({ plugin: { marketplace: 'plugin', name: 'other' } }), /does not list plugin "other"/],
  ]) {
    it(`refuses ${what} before it calls claude or writes the config`, () => {
      setup();
      const before = rawConfig();
      assert.equal(ext('install', root), false);
      assert.match(out.join('\n'), reason);
      assert.deepEqual(commands, []);
      assert.equal(rawConfig(), before);
    });
  }

  it('refuses a marketplace name registered from another folder', () => {
    marketplaces = [{ name: 'probe-market', source: 'directory', path: path.join(os.tmpdir(), 'elsewhere') }];
    assert.equal(ext('install', root), false);
    assert.match(out.join('\n'), /marketplace "probe-market" is registered from .*elsewhere\. Remove it with: claude plugin marketplace remove probe-market/);
    assert.deepEqual(commands, ['claude --version', 'claude plugin marketplace list --json']);
    assert.equal(fs.existsSync(configFile()), false);
  });

  it('writes no entry when the plugin install fails', () => {
    results['claude plugin install probe@probe-market'] = { ok: false, error: 'boom' };
    assert.equal(ext('install', root), false);
    assert.match(out.join('\n'), /boom[\s\S]*probe is not added/);
    assert.equal(fs.existsSync(configFile()), false);
  });

  it('refuses an npm or URL source', () => {
    for (const target of ['npm:probe', 'https://github.com/o/r']) assert.equal(ext('install', target), false);
    assert.match(out.join('\n'), /Only a registry name, a github: source or a local folder installs/);
    assert.deepEqual(commands, []);
  });

  describe('from GitHub', () => {
    let remote;
    let repo;
    const gitIn = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
    const commit = (message) => {
      fs.cpSync(root, path.join(repo, 'ext'), { recursive: true });
      gitIn(repo, 'add', '-A');
      gitIn(repo, 'commit', '--quiet', '-m', message);
      return gitIn(repo, 'rev-parse', 'HEAD');
    };
    const extensions = () => path.join(hubDir, 'extensions');
    const clone = () => path.join(extensions(), 'probe');
    const extRoot = () => path.join(clone(), 'ext');
    const gh = (...argv) => runExt(argv, ctx({ githubBase: remote }));

    beforeEach(() => {
      remote = tmp('hub-ext-gh-');
      repo = path.join(remote, 'o', 'r');
      fs.mkdirSync(repo, { recursive: true });
      gitIn(repo, 'init', '--quiet', '-b', 'main');
      writeJson(path.join(repo, 'other', 'big.json'), {});
    });

    afterEach(() => fs.rmSync(remote, { recursive: true, force: true }));

    it('previews what the plugin and the mod of a clone bring, and keeps no clone', () => {
      manifest({ plugin: PLUGIN, mod: 'mod' });
      writeJson(path.join(root, 'mod', 'mod.json'), { manifest: 1, kind: 'mod', id: 'probe', targets: { kanban: { surface: 1, js: ['kanban.js'] } } });
      fs.writeFileSync(path.join(root, 'mod', 'kanban.js'), '');
      writeJson(path.join(marketDir(), 'plugins', 'probe', 'hooks', 'hooks.json'), {});
      commit('one');
      assert.equal(gh('install', 'github:o/r/ext', '--preview'), true);
      assert.deepEqual(JSON.parse(out.at(-1)).code, ['a server the hub starts', 'Claude Code plugin probe@probe-market with hooks, in your sessions', 'JS in kanban']);
      assert.deepEqual(fs.readdirSync(extensions()), []);
    });

    it('clones only the folder into the hub dir and writes an entry with a path relative to it', () => {
      const sha = commit('one');
      assert.equal(gh('install', 'github:o/r/ext'), true);
      assert.deepEqual(commands, installCmds(extRoot()));
      assert.deepEqual(config().apps, [{ id: 'probe', path: 'extensions/probe/ext', source: 'github:o/r/ext', sha }]);
      assert.ok(fs.existsSync(path.join(extRoot(), 'hub-app.json')));
      assert.equal(fs.existsSync(path.join(clone(), 'other')), false);
      assert.deepEqual(fs.readdirSync(extensions()), ['probe']);
      assert.match(out.join('\n'), new RegExp(`Installed probe from github:o/r/ext at ${sha.slice(0, 7)}`));
    });

    it('says what runs and asks before an app installs, and on no deletes the clone and writes nothing', () => {
      const sha = commit('one');
      const asked = [];
      const no = runExt(['install', 'github:o/r/ext'], ctx({ githubBase: remote, ask: (q) => (asked.push(q), 'n') }));
      assert.equal(no, false);
      assert.deepEqual(asked, ['  Install it? [y/N] ']);
      assert.ok(out.includes(`\n  probe from github:o/r/ext at ${sha.slice(0, 7)}`));
      assert.ok(out.includes('  It runs with your rights:\n    a server the hub starts\n    Claude Code plugin probe@probe-market, in your sessions'));
      assert.deepEqual(commands, []);
      assert.equal(rawConfig(), null);
      assert.deepEqual(fs.readdirSync(extensions()), []);
    });

    it('previews what it brings as JSON, and leaves nothing behind', () => {
      const sha = commit('one');
      const stale = path.join(extensions(), '.clone-old');
      fs.mkdirSync(stale, { recursive: true });
      fs.utimesSync(stale, new Date(0), new Date(0));
      assert.equal(gh('install', 'github:o/r/ext', '--preview'), true);
      const about = JSON.parse(out.at(-1));
      assert.deepEqual([about.kind, about.sha, about.target, about.skills], ['app', sha, 'github:o/r/ext', true]);
      assert.deepEqual(about.code, ['a server the hub starts', 'Claude Code plugin probe@probe-market, in your sessions']);
      assert.deepEqual([commands, rawConfig(), fs.readdirSync(extensions())], [[], null, []]);
    });

    it('installs the commit of --at, and updates still follow the branch', () => {
      const first = commit('one');
      manifest({ plugin: PLUGIN, name: 'Two' });
      const second = commit('two');
      assert.equal(gh('install', 'github:o/r/ext', '--at', first), true);
      assert.deepEqual(config().apps[0], { id: 'probe', path: 'extensions/probe/ext', source: 'github:o/r/ext', sha: first });
      assert.equal(gh('update', 'probe'), true);
      assert.equal(config().apps[0].sha, second);
      for (const args of [['install', root, '--at', first], ['install', 'github:o/r/ext', '--at', 'main'], ['remove', 'probe', '--preview']]) assert.equal(gh(...args), false, args.join(' '));
    });

    it('pins a commit, and update keeps it there', () => {
      const first = commit('one');
      manifest({ plugin: PLUGIN, name: 'Two' });
      commit('two');
      assert.equal(gh('install', `github:o/r/ext@${first}`), true);
      assert.deepEqual(config().apps[0], { id: 'probe', path: 'extensions/probe/ext', source: 'github:o/r/ext', ref: first, sha: first });
      assert.equal(JSON.parse(fs.readFileSync(path.join(extRoot(), 'hub-app.json'), 'utf8')).name, undefined);
      assert.equal(gh('update', 'probe'), true);
      assert.equal(config().apps[0].sha, first);
    });

    it('follows a branch', () => {
      commit('one');
      gitIn(repo, 'checkout', '--quiet', '-b', 'dev');
      manifest({ plugin: PLUGIN, name: 'Dev' });
      const dev = commit('dev');
      assert.equal(gh('install', 'github:o/r/ext@dev'), true);
      assert.deepEqual(config().apps[0], { id: 'probe', path: 'extensions/probe/ext', source: 'github:o/r/ext', ref: 'dev', sha: dev });
    });

    it('updates to the latest commit and installs the plugin again', () => {
      commit('one');
      gh('install', 'github:o/r/ext');
      manifest({ plugin: PLUGIN, name: 'Two' });
      const two = commit('two');
      commands = [];
      assert.equal(gh('update', 'probe'), true);
      assert.equal(config().apps[0].sha, two);
      assert.equal(JSON.parse(fs.readFileSync(path.join(extRoot(), 'hub-app.json'), 'utf8')).name, 'Two');
      assert.deepEqual(commands, updateCmds(extRoot()));
    });

    it('asks again on an update that moves the code, and keeps the old commit on no', () => {
      fs.rmSync(path.join(root, 'hub-app.json'));
      const modFiles = (js) => {
        fs.writeFileSync(path.join(root, 'kanban.js'), js);
        writeJson(path.join(root, 'mod.json'), { manifest: 1, kind: 'mod', id: 'probe', targets: { kanban: { surface: 1, js: ['kanban.js'] } } });
      };
      const asked = [];
      let answer = 'y';
      const modGh = (...argv) => runExt(argv, ctx({ githubBase: remote, ask: (q) => (asked.push(q), answer) }));
      modFiles('one()');
      const one = commit('one');
      assert.equal(modGh('install', 'github:o/r/ext'), true);
      assert.equal(asked.length, 1);
      assert.equal(modGh('update', 'probe'), true);
      assert.equal(asked.length, 1, 'no new commit, nothing to ask');
      modFiles('two()');
      const two = commit('two');
      modFiles('three()');
      commit('three');
      answer = 'n';
      out = [];
      assert.equal(modGh('update', 'probe'), false);
      assert.deepEqual(asked.slice(1), ['  Update it? [y/N] ']);
      assert.ok(out.includes(`\n  probe ${one.slice(0, 7)} -> ${gitIn(repo, 'rev-parse', 'HEAD').slice(0, 7)} (2 commits)`));
      assert.ok(out.includes('  It runs with your rights: JS in kanban'));
      assert.match(out.join('\n'), /probe keeps the code it had/);
      assert.equal(config().mods[0].sha, one);
      assert.equal(fs.readFileSync(path.join(extRoot(), 'kanban.js'), 'utf8'), 'one()');
      assert.notEqual(two, one);
    });

    it('goes back to the installed commit when the new code needs a newer hub', () => {
      const one = commit('one');
      gh('install', 'github:o/r/ext');
      manifest({ plugin: PLUGIN, requires: { hub: '99.0.0' } });
      commit('two');
      commands = [];
      assert.equal(gh('update', 'probe'), false);
      assert.match(out.join('\n'), /it needs hub 99\.0\.0/);
      assert.equal(config().apps[0].sha, one);
      assert.equal(gitIn(clone(), 'rev-parse', 'HEAD'), one);
      assert.deepEqual(commands, []);
    });

    it('removes the plugin, the entry and the clone', () => {
      commit('one');
      gh('install', 'github:o/r/ext');
      assert.equal(gh('remove', 'probe'), true);
      assert.deepEqual(config().apps, []);
      assert.equal(fs.existsSync(clone()), false);
      assert.match(out.join('\n'), /Removed probe and its clone/);
    });

    it('installs only the plugin when the hub has the extension from the same source', () => {
      const sha = commit('one');
      gh('install', 'github:o/r/ext');
      const entries = config().apps;
      commands = [];
      assert.equal(gh('install', 'github:o/r/ext'), true);
      assert.deepEqual(commands, installCmds(extRoot()));
      assert.deepEqual(config().apps, entries);
      assert.deepEqual(fs.readdirSync(extensions()), ['probe']);
      assert.match(out.join('\n'), new RegExp(`already in the hub, at ${sha.slice(0, 7)}`));
    });

    it('installs npm dependencies with install scripts off before the plugin', () => {
      writeJson(path.join(root, 'package.json'), { name: 'probe', dependencies: { express: '^4.0.0' } });
      commit('one');
      assert.equal(gh('install', 'github:o/r/ext'), true);
      assert.equal(commands[0], `npm install --omit=dev --ignore-scripts --no-audit --no-fund --prefix "${extRoot()}"`);
    });

    it('deletes the clone and writes no entry when the plugin install fails', () => {
      commit('one');
      results['claude plugin install probe@probe-market'] = { ok: false, error: 'boom' };
      assert.equal(gh('install', 'github:o/r/ext'), false);
      assert.equal(fs.existsSync(configFile()), false);
      assert.deepEqual(fs.readdirSync(extensions()), []);
    });

    for (const [target, reason] of [
      ['github:o', /not a GitHub source/],
      ['github:o/nope', /git clone failed/],
      ['github:o/r/ext@nope', /nope is not a branch or a commit/],
      ['github:o/r/missing', /hub-app\.json/],
    ]) {
      it(`refuses ${target} and leaves no clone`, () => {
        commit('one');
        assert.equal(gh('install', target), false);
        assert.match(out.join('\n'), reason);
        assert.deepEqual(commands, []);
        assert.equal(fs.existsSync(configFile()), false);
        assert.deepEqual(fs.existsSync(extensions()) ? fs.readdirSync(extensions()) : [], []);
      });
    }

    it('installs a Kanban add-on by its registry name into the hub dir, and removes it with its clone', () => {
      addonManifest();
      const sha = commit('one');
      writeJson(registry(), { extensions: [{ id: 'probe', kind: 'addon', source: 'github:o/r/ext', sha, pinned: false }] });
      assert.equal(gh('install', 'probe'), true);
      assert.deepEqual(commands, [dockAdd(extRoot())]);
      assert.deepEqual(config().addons, [{ id: 'probe', path: 'extensions/probe/ext', source: 'github:o/r/ext', sha }]);
      assert.equal(gh('remove', 'probe'), true);
      assert.deepEqual(commands, [dockAdd(extRoot()), dockRm()]);
      assert.deepEqual(config().addons, []);
      assert.equal(fs.existsSync(clone()), false);
    });

    describe('by a registry name', () => {
      const listing = (...extensions) => writeJson(registry(), { extensions });

      it('installs the source the registry lists and keeps that source in the entry', () => {
        const sha = commit('one');
        listing({ id: 'other', source: 'github:o/nope', pinned: false }, { id: 'probe', source: 'github:o/r/ext', sha, pinned: false });
        assert.equal(gh('install', 'probe'), true);
        assert.deepEqual(commands, installCmds(extRoot()));
        assert.deepEqual(config().apps, [{ id: 'probe', path: 'extensions/probe/ext', source: 'github:o/r/ext', sha }]);
        assert.match(out.join('\n'), /probe: github:o\/r\/ext, from the registry/);
      });

      it('installs a pinned entry at its commit', () => {
        const first = commit('one');
        manifest({ plugin: PLUGIN, name: 'Two' });
        commit('two');
        listing({ id: 'probe', source: 'github:o/r/ext', sha: first, pinned: true });
        assert.equal(gh('install', 'probe'), true);
        assert.deepEqual(config().apps[0], { id: 'probe', path: 'extensions/probe/ext', source: 'github:o/r/ext', ref: first, sha: first });
      });

      it('installs the registry entry when a folder has that name, and the folder with ./ or when the registry does not list it', () => {
        commit('one');
        const listed = { id: 'probe', source: 'github:o/r/ext', pinned: false };
        const local = { id: 'probe', path: path.join(remote, 'probe').replaceAll('\\', '/'), source: 'local' };
        fs.cpSync(root, path.join(remote, 'probe'), { recursive: true });
        const cwd = process.cwd();
        process.chdir(remote);
        try {
          assert.equal(gh('install', 'probe'), false);
          assert.match(out.join('\n'), /Cannot read the registry[\s\S]*ext install \.\/probe/);
          listing(listed);
          assert.equal(gh('install', 'probe'), true);
          assert.equal(config().apps[0].source, 'github:o/r/ext');
          for (const [target, ...list] of [['./probe', listed], ['probe']]) {
            assert.equal(gh('remove', 'probe'), true);
            listing(...list);
            assert.equal(gh('install', target), true);
            assert.deepEqual(config().apps, [local]);
          }
        } finally {
          process.chdir(cwd);
        }
      });

      for (const [why, list, reason] of [
        ['a name the registry does not list', [], /"probe" is not an app the hub runs, a folder, or an extension in the registry/],
        ['an entry whose manifest has another id', [{ id: 'other', source: 'github:o/r/ext', pinned: false }], /lists other at github:o\/r\/ext, but its hub-app\.json has the id probe/],
        ['an entry that is not a GitHub source', [{ id: 'probe', source: 'https://example.com/x', pinned: false }], /not a GitHub source/],
      ]) {
        it(`refuses ${why} and leaves no clone`, () => {
          commit('one');
          listing(...list);
          const name = list[0]?.id ?? 'probe';
          assert.equal(gh('install', name), false);
          assert.match(out.join('\n'), reason);
          assert.equal(fs.existsSync(configFile()), false);
          assert.deepEqual(fs.existsSync(extensions()) ? fs.readdirSync(extensions()) : [], []);
        });
      }

      it('names the registry when it cannot read it', () => {
        assert.equal(gh('install', 'probe'), false);
        assert.match(out.join('\n'), /Cannot read the registry .*registry\.json/);
        fs.writeFileSync(registry(), '{"items":[]}');
        assert.equal(gh('install', 'probe'), false);
        assert.match(out.join('\n'), /has no extensions list/);
      });
    });
  });

  it('updates a linked extension by installing its plugin again', () => {
    ext('install', root);
    commands = [];
    assert.equal(ext('update', 'probe'), true);
    assert.deepEqual(commands, updateCmds());
  });

  it("runs the manifest's own install command to install and update, and the plugin commands to remove", () => {
    manifest({ plugin: { ...PLUGIN, install: 'probe --install' } });
    assert.equal(ext('install', root), true);
    assert.equal(ext('update', 'probe'), true);
    assert.equal(ext('remove', 'probe'), true);
    assert.deepEqual(commands, [
      'claude --version',
      'probe --install',
      'claude --version',
      'probe --install',
      'claude --version',
      'claude plugin uninstall probe@probe-market',
      'claude plugin marketplace remove probe-market',
    ]);
  });

  it("runs the app's own bin through node, because the bin is not on PATH when the app comes with the hub", () => {
    manifest({ plugin: { ...PLUGIN, install: 'probe --install --yes' } });
    writeJson(path.join(root, 'package.json'), { name: 'probe', bin: { probe: 'cli.js' } });
    assert.equal(ext('install', root), true);
    assert.equal(commands.at(-1), `"${process.execPath}" "${path.join(root, 'cli.js')}" --install --yes`);
  });

  it('installs the plugin of a built-in app, here a fork of kanban', () => {
    manifest({ id: 'kanban', plugin: PLUGIN });
    writeJson(configFile(), { apps: [{ id: 'kanban', path: root }] });
    assert.equal(ext('install', 'kanban'), true);
    assert.deepEqual(commands, installCmds());
  });

  it('removes only the plugin of a built-in app, also of one that is off', () => {
    manifest({ id: 'cost', plugin: { ...PLUGIN, install: 'probe --install' } });
    for (const enabled of [true, false]) {
      writeJson(configFile(), { apps: [{ id: 'cost', path: root, enabled }] });
      const before = rawConfig();
      commands = [];
      assert.equal(ext('remove', 'cost'), true);
      assert.deepEqual(commands, ['claude --version', 'claude plugin uninstall probe@probe-market', 'claude plugin marketplace remove probe-market']);
      assert.equal(rawConfig(), before);
      assert.doesNotMatch(out.join('\n'), /needs its plugin/);
    }
    results['claude plugin uninstall probe@probe-market'] = { ok: false, error: 'boom' };
    assert.equal(ext('remove', 'cost'), false);
    manifest({ id: 'cost' });
    assert.equal(ext('remove', 'cost'), false);
    assert.match(out.at(-1), /no plugin/);
  });

  describe("the plugin of cost, from the hub's marketplace", () => {
    const NEW = 'probe@claude-code-hub';
    const OLD = 'probe@probe-market';
    const market = () => path.join(hubDir, 'plugin');
    const install = () => [
      'claude --version',
      'claude plugin marketplace list --json',
      `claude plugin marketplace add "${market()}"`,
      'claude plugin marketplace update claude-code-hub',
      `claude plugin install ${NEW}`,
    ];
    const installed = (...ids) =>
      writeJson(path.join(configDir, 'plugins', 'installed_plugins.json'), { plugins: Object.fromEntries(ids.map((id) => [id, [{ scope: 'user', version: '0.1.0' }]])) });
    const marketplacesKnown = (...names) => writeJson(path.join(configDir, 'plugins', 'known_marketplaces.json'), Object.fromEntries(names.map((n) => [n, {}])));
    // The fake CLI: an uninstall takes the plugin off the record.
    const cli = (cmd) => {
      const id = /^claude plugin uninstall (\S+)/.exec(cmd)?.[1];
      const file = path.join(configDir, 'plugins', 'installed_plugins.json');
      if (id && fs.existsSync(file)) installed(...Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).plugins).filter((p) => p !== id));
      return exec(cmd);
    };
    const run = (...argv) => {
      commands = [];
      return runExt(argv, ctx({ exec: cli }));
    };

    beforeEach(() => {
      manifest({ id: 'cost', plugin: PLUGIN });
      writeJson(configFile(), { apps: [{ id: 'cost', path: root }] });
    });

    it('copies every optional plugin next to the hub plugin, and gives the same result on each run', () => {
      for (let i = 0; i < 2; i++) {
        assert.equal(run('install', 'cost'), true);
        assert.deepEqual(commands, install());
        const { name, plugins } = JSON.parse(fs.readFileSync(path.join(market(), '.claude-plugin', 'marketplace.json'), 'utf8'));
        assert.equal(name, 'claude-code-hub');
        assert.deepEqual(plugins.map((p) => p.name).sort(), ['claude-code-hub', 'memory-diagnoser', 'probe']);
        for (const p of plugins) assert.ok(fs.existsSync(path.join(market(), p.source, '.claude-plugin', 'plugin.json')), p.name);
      }
    });

    it('takes away the old plugin and its marketplace after the install, and keeps an old one that was off turned off', () => {
      marketplacesKnown('probe-market');
      const gone = [`claude plugin uninstall ${OLD}`, 'claude plugin marketplace remove probe-market'];
      installed(OLD);
      assert.equal(run('install', 'cost'), true);
      assert.deepEqual(commands, [...install(), ...gone]);
      installed(OLD);
      writeJson(path.join(configDir, 'settings.json'), { enabledPlugins: { [OLD]: false } });
      assert.equal(run('install', 'cost'), true);
      assert.deepEqual(commands, [...install(), `claude plugin disable ${NEW} --scope user`, ...gone]);
    });

    it('keeps the old plugin when the install fails', () => {
      installed(OLD);
      results[`claude plugin install ${NEW}`] = { ok: false, error: 'boom' };
      assert.equal(run('install', 'cost'), false);
      assert.deepEqual(commands, install());
    });

    it('removes the plugin, and the marketplace only with its last plugin', () => {
      installed(NEW, 'claude-code-hub@claude-code-hub');
      assert.equal(run('remove', 'cost'), true);
      assert.deepEqual(commands, ['claude --version', `claude plugin uninstall ${NEW}`]);
      installed(NEW);
      assert.equal(run('remove', 'cost'), true);
      assert.deepEqual(commands, ['claude --version', `claude plugin uninstall ${NEW}`, 'claude plugin marketplace remove claude-code-hub']);
    });

    it('removes a plugin that is still under its old id', () => {
      installed(OLD, 'claude-code-hub@claude-code-hub');
      marketplacesKnown('probe-market');
      assert.equal(run('remove', 'cost'), true);
      assert.deepEqual(commands.slice(2), [`claude plugin uninstall ${OLD}`, 'claude plugin marketplace remove probe-market']);
    });
  });

  it('says that the hub offers a removed plugin of kanban again', () => {
    manifest({ id: 'kanban', plugin: PLUGIN });
    writeJson(configFile(), { apps: [{ id: 'kanban', path: root }] });
    assert.equal(ext('remove', 'kanban'), true);
    assert.match(out.at(-1), /kanban needs its plugin/);
  });

  it('--install installs the plugins of the enabled built-in apps and not of extensions', () => {
    manifest({ id: 'kanban', plugin: PLUGIN });
    const swarm = tmp('hub-ext-swarm-');
    writeJson(path.join(swarm, 'hub-app.json'), { manifest: 1, id: 'swarm', run: { entry: 'server.js' }, plugin: PLUGIN });
    const off = APPS.filter((a) => a.id !== 'kanban').map(({ id }) => ({ id, enabled: false }));
    writeJson(configFile(), { apps: [{ id: 'kanban', path: root }, { id: 'swarm', path: swarm, source: 'local' }, ...off] });
    assert.equal(installBuiltInPlugins({ hubDir, configDir: () => configDir, exec }), true);
    assert.deepEqual(commands, installCmds());
    fs.rmSync(swarm, { recursive: true, force: true });
  });

  it('removes the plugin and the entry of a linked extension and keeps its folder', () => {
    writeJson(configFile(), { apps: [{ id: 'cost', enabled: false }] });
    ext('install', root);
    commands = [];
    assert.equal(ext('remove', 'probe'), true);
    assert.deepEqual(commands, [
      'claude --version',
      'claude plugin uninstall probe@probe-market',
      'claude plugin marketplace remove probe-market',
    ]);
    assert.deepEqual(config().apps, [{ id: 'cost', enabled: false }]);
    assert.ok(fs.existsSync(path.join(root, 'hub-app.json')));
  });

  it('installs only the plugin of an extension the hub has, by id or by its folder', () => {
    ext('install', root);
    const entries = config().apps;
    for (const target of ['probe', root]) {
      commands = [];
      assert.equal(ext('install', target), true);
      assert.deepEqual(commands, installCmds());
    }
    assert.deepEqual(config().apps, entries);
  });

  it('refuses update and remove for an id that ext did not add, and install for an unknown id', () => {
    writeJson(configFile(), { apps: [{ id: 'board', path: 'forks/board' }] });
    for (const cmd of ['update', 'remove']) assert.equal(ext(cmd, 'board'), false);
    assert.match(out.join('\n'), /"board" is not an extension/);
    writeJson(registry(), { extensions: [] });
    assert.equal(ext('install', 'nope'), false);
    assert.match(out.join('\n'), /"nope" is not an app the hub runs, a folder, or an extension in the registry/);
    assert.equal(ext('install', 'No/Such'), false);
    assert.match(out.join('\n'), /"No\/Such" is not an app the hub runs, and no folder has that name/);
    assert.deepEqual(commands, []);
  });

  it('lists a linked extension as local with its path and plugin state', () => {
    ext('install', root);
    out = [];
    assert.equal(ext('list'), true);
    assert.deepEqual(out, [`  probe  local ${root.replaceAll('\\', '/')}  probe@probe-market missing`]);
  });

  it('lists by category with no network, and what has none under Other', () => {
    const content = path.join(configDir, 'content');
    writeJson(path.join(content, 'extension-categories.json'), [{ id: 'a', name: "A's" }, { id: 'empty', name: 'Empty' }, { id: 'b', name: 'B' }]);
    for (const [id, category] of [['one', 'b'], ['two', 'a'], ['odd', 'gone']]) writeJson(path.join(content, 'extensions', `${id}.json`), { category });
    const entries = ['one', 'odd', 'two', 'mine'].map((id) => ({ id, path: root, source: 'local' }));
    writeJson(configFile(), { apps: [], mods: entries });
    const listed = (dir) => {
      out = [];
      assert.equal(runExt(['list'], { ...ctx(), content: dir }), true);
      return out.map((l) => l.trim().split('  ')[0]);
    };
    assert.deepEqual(listed(content), ["A's", 'two', 'B', 'one', 'Other', 'odd', 'mine']);
    assert.deepEqual(listed(path.join(configDir, 'none')), ['one', 'odd', 'two', 'mine']);
  });

  describe('a Kanban dock add-on', () => {
    beforeEach(() => addonManifest());

    it('refuses settings that Kanban will not take before it installs the plugin', () => {
      addonManifest({ settings: [{ key: 'cwd', type: 'folder', label: 'Folder' }] });
      assert.equal(ext('install', root), false);
      assert.match(out.join('\n'), /settings "cwd": the board fills \{cwd\} itself/);
      assert.deepEqual(commands, []);
    });

    it('links a folder: puts it on the dock of the config dir and keeps it in addons, not apps', () => {
      assert.equal(ext('install', root), true);
      assert.deepEqual(commands, [dockAdd()]);
      assert.deepEqual(config(), {
        apps: [{ id: 'kanban', path: kanbanDir() }],
        addons: [{ id: 'probe', path: root.replaceAll('\\', '/'), source: 'local' }],
      });
      assert.match(out.join('\n'), /on the Kanban dock of every session/);
    });

    it('puts an installed add-on on the dock again by its id or folder, updates, lists and removes it', () => {
      ext('install', root);
      for (const target of ['probe', root]) assert.equal(ext('install', target), true);
      assert.equal(ext('update', 'probe'), true);
      assert.match(out.join('\n'), /Ctrl\+R on its row/);
      out = [];
      assert.equal(ext('list'), true);
      assert.deepEqual(out, [`  probe  local ${root.replaceAll('\\', '/')}  dock add-on`]);
      assert.equal(ext('remove', 'probe'), true);
      assert.deepEqual(commands, [dockAdd(), dockAdd(), dockAdd(), `${dockAdd()} --existing`, dockRm()]);
      assert.match(out.at(-1), /no longer in Kanban/);
      assert.deepEqual(config().addons, []);
      assert.ok(fs.existsSync(path.join(root, 'addon.json')));
    });

    describe('--scope session', () => {
      const SESSION = '11111111-1111-4111-8111-111111111111';
      const here = () => kanbanCmd(`addon add --manifest "${root}" --session ${SESSION}`);
      const env = { PREVIEW_SESSION: process.env.PREVIEW_SESSION, CLAUDE_CODE_SESSION_ID: process.env.CLAUDE_CODE_SESSION_ID };
      beforeEach(() => {
        delete process.env.PREVIEW_SESSION;
        process.env.CLAUDE_CODE_SESSION_ID = SESSION;
      });
      afterEach(() => {
        for (const [k, v] of Object.entries(env)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      });

      it('puts it in the current session only, again by id, and keeps the scope in the entry', () => {
        assert.equal(ext('install', root, '--scope', 'session'), true);
        assert.match(out.join('\n'), /on the Kanban dock of this session/);
        assert.deepEqual(config().addons, [{ id: 'probe', path: root.replaceAll('\\', '/'), source: 'local', scope: 'session' }]);
        assert.equal(ext('install', 'probe', '--scope', 'session'), true);
        assert.deepEqual(commands, [here(), here()]);
        out = [];
        ext('list');
        assert.match(out[0], /dock add-on, in single sessions or projects$/);
      });

      it('updates the places that have it and adds none, and removes it from every session', () => {
        ext('install', root, '--scope', 'session');
        commands = [];
        assert.equal(ext('update', 'probe'), true);
        assert.deepEqual(commands, [dockUpdate()]);
        assert.doesNotMatch(out.at(-1), /ext install/);
        commands = [];
        assert.equal(ext('remove', 'probe'), true);
        assert.deepEqual(commands, [dockRm()]);
      });

      it('refuses the other scope for an installed add-on, by id and by folder', () => {
        ext('install', root, '--scope', 'session');
        for (const target of ['probe', root]) assert.equal(ext('install', target), false);
        assert.match(out.at(-1), /installed for single sessions/);
        ext('remove', 'probe');
        ext('install', root, '--scope', 'global');
        commands = [];
        for (const target of ['probe', root]) assert.equal(ext('install', target, '--scope', 'session'), false);
        assert.match(out.at(-1), /already in every session/);
        assert.deepEqual(commands, []);
      });

      it('takes the session from --session, and refuses a run with none or with a bad flag', () => {
        delete process.env.CLAUDE_CODE_SESSION_ID;
        assert.equal(ext('install', root, '--scope', 'session'), false);
        assert.match(out.at(-1), /needs a session/);
        for (const flags of [['--scope', 'user'], ['--session', SESSION], ['--scope', 'session', '--session', 'a"b'], ['--scope', 'session', '--session', SESSION, '--dir', configDir]]) {
          assert.equal(ext('install', root, ...flags), false, flags.join(' '));
        }
        assert.equal(ext('update', 'probe', '--scope', 'session', '--session', SESSION), false);
        assert.deepEqual(commands, []);
        assert.equal(ext('install', root, '--scope', 'session', '--session', SESSION), true);
        assert.deepEqual(commands, [here()]);
      });

      it('is for add-ons only', () => {
        for (const target of ['kanban', 'voice', 'xmas']) {
          assert.equal(ext('install', target, '--scope', 'session'), false);
          assert.match(out.at(-1), /is not a dock add-on/);
        }
      });
    });

    describe('--scope project', () => {
      const SESSION = '11111111-2222-4333-8444-555555555555';
      const add = (where) => kanbanCmd(`addon add --manifest "${root}" ${where}`);

      it('names the folder, or lets the board find the project of the session', () => {
        for (const where of [`--project "${root}"`, `--project --session ${SESSION} --from-sessions`]) results[add(where)] = { ok: true, output: 'a1  Probe\nProject: C:\\Work' };
        assert.equal(ext('install', root, '--scope', 'project', '--project', root), true);
        assert.deepEqual(commands, [add(`--project "${root}"`)]);
        assert.equal(config().addons[0].scope, 'session');
        assert.match(out.at(-1), /every session of the project/);
        commands = [];
        assert.equal(ext('install', 'probe', '--scope', 'project', '--session', SESSION, '--from-sessions'), true);
        assert.deepEqual(commands, [add(`--project --session ${SESSION} --from-sessions`)]);
        assert.equal(config().addons[0].scope, 'session');
      });

      it('fails when a Kanban from before the project scope adds it to one session', () => {
        results[add(`--project --session ${SESSION}`)] = { ok: true, output: 'a1  Probe (this session)' };
        assert.equal(ext('install', root, '--scope', 'project', '--session', SESSION), false);
        assert.match(out.join('\n'), /does not know project add-ons.*Update Kanban/);
      });

      it('names the project that the board found, and passes on what Kanban says', () => {
        results[add(`--project --session ${SESSION}`)] = { ok: true, output: 'a1  Probe (every session of the project) (updated)\n  For the agent: x\nProject: C:\\Work (old)\\App' };
        assert.equal(ext('install', root, '--scope', 'project', '--session', SESSION), true);
        assert.ok(out.includes('  Project: C:\\Work (old)\\App'), out.join('\n'));
        const old = 'Not updated: probe, a2 in every session: no url.';
        const port = 'Port 4172 is used by Judgment calls. This add-on got 4174.';
        const icon = 'Icon not used: icon.svg is missing. The first letter of the title shows.';
        results[kanbanCmd(`addon add --manifest "${root}" --global --offline --from-sessions`)] = { ok: true, output: `${icon}\n${port}\n${old}\na2  Probe (every session)` };
        assert.equal(ext('install', 'probe', '--from-sessions'), true);
        for (const line of [icon, port, old]) assert.ok(out.includes(`  ${line}`), out.join('\n'));
      });

      it('refuses it for an add-on of every session, and flags that do not go together', () => {
        ext('install', root);
        assert.equal(ext('install', 'probe', '--scope', 'project', '--project', root, '--from-sessions'), false);
        assert.match(out.at(-1), /already in every session.*ext remove probe first/);
        for (const flags of [['--project', root], ['--scope', 'project', '--project', root, '--session', SESSION], ['--scope', 'project', '--project', root, '--dir', configDir]]) {
          assert.equal(ext('install', 'probe', ...flags), false, flags.join(' '));
        }
      });
    });

    describe('--from-sessions and --set', () => {
      const SESSION = '11111111-1111-4111-8111-111111111111';
      const inSession = () => ext('install', root, '--scope', 'session', '--session', SESSION);

      it('moves an add-on of single sessions to every session, by id and by folder', () => {
        for (const target of ['probe', root]) {
          inSession();
          commands = [];
          assert.equal(ext('install', target, '--from-sessions'), true);
          assert.deepEqual(commands, [kanbanCmd(`addon add --manifest "${root}" --global --offline --from-sessions`)]);
          assert.equal(config().addons[0].scope, undefined);
          ext('remove', 'probe');
        }
      });

      it('keeps the single-session scope when the move fails', () => {
        inSession();
        results[kanbanCmd(`addon add --manifest "${root}" --global --offline --from-sessions`)] = { ok: false, error: 'boom' };
        assert.equal(ext('install', 'probe', '--from-sessions'), false);
        assert.equal(config().addons[0].scope, 'session');
      });

      it('passes each value as an argument, with no shell', () => {
        const runs = [];
        const execFile = (file, args) => {
          runs.push([file, ...args]);
          return { ok: true, output: '' };
        };
        assert.equal(runExt(['install', root, '--set', 'root=C:/a b" & c', '--set=x=1', '--force'], ctx({ execFile })), true);
        assert.deepEqual(runs, [
          [process.execPath, path.join(kanbanDir(), 'server.js'), 'addon', 'add', '--manifest', root, '--global', '--offline', '--set', 'root=C:/a b" & c', '--set', 'x=1', '--force'],
        ]);
      });

      it('refuses them where they do not apply', () => {
        assert.equal(ext('install', root, '--set', 'root'), false);
        assert.equal(ext('install', root, '--force'), false);
        assert.equal(ext('remove', 'probe', '--set', 'a=b'), false);
        assert.equal(ext('install', root, '--scope', 'session', '--session', SESSION, '--from-sessions'), false);
        for (const flags of [['--from-sessions'], ['--set', 'a=b']]) {
          assert.equal(ext('install', 'xmas', ...flags), false);
          assert.match(out.at(-1), /is not a dock add-on/);
        }
        assert.deepEqual(commands, []);
      });
    });

    it('says that an add-on with "place": "pane" is a tab', () => {
      addonManifest({ place: 'pane' });
      assert.equal(ext('install', root), true);
      assert.match(out.join('\n'), /It is a tab of every session/);
      assert.doesNotMatch(out.join('\n'), /on the Kanban dock/);
    });

    it('writes no entry when the dock step fails, and refuses with Kanban off', () => {
      results[dockAdd()] = { ok: false, error: 'boom' };
      assert.equal(ext('install', root), false);
      assert.match(out.join('\n'), /boom[\s\S]*Adding it to Kanban failed, so probe is not added/);
      assert.equal(config().addons, undefined);
      writeJson(configFile(), { apps: [{ id: 'kanban', enabled: false }] });
      assert.equal(ext('install', root), false);
      assert.match(out.join('\n'), /it needs kanban enabled in the hub/);
    });

    it('refuses an id an app has, and a manifest with a bad id', () => {
      writeJson(configFile(), { apps: [{ id: 'kanban', path: kanbanDir() }, { id: 'probe', path: 'x' }] });
      assert.equal(ext('install', root), false);
      assert.match(out.join('\n'), /already has an entry for it/);
      addonManifest({ id: 'Probe_1' });
      assert.equal(ext('install', root), false);
      assert.match(out.join('\n'), /addon\.json: an add-on manifest needs "kind": "addon" and an id/);
      assert.deepEqual(commands, []);
    });

    describe('with a plugin', () => {
      const SESSION = '11111111-1111-4111-8111-111111111111';
      const session = ['--scope', 'session', '--session', SESSION];
      const here = (id = SESSION) => kanbanCmd(`addon add --manifest "${root}" --session ${id}`);
      const uninstallCmds = ['claude --version', 'claude plugin uninstall probe@probe-market', 'claude plugin marketplace remove probe-market'];
      const record = (name, value) => writeJson(path.join(configDir, 'plugins', name), value);
      const recordPlugin = (on) => record('installed_plugins.json', { version: 2, plugins: on ? { 'probe@probe-market': [{ scope: 'user', version: '0.1.0' }] } : {} });
      const recordMarket = (on) => record('known_marketplaces.json', on ? { 'probe-market': {} } : {});
      // Keeps the records of the config dir as the claude CLI does.
      const recorded = (...argv) =>
        runExt(argv, ctx({
          exec: (cmd) => {
            const res = exec(cmd);
            if (!res.ok) return res;
            if (cmd.startsWith('claude plugin marketplace add')) recordMarket(true);
            if (cmd.startsWith('claude plugin marketplace remove')) recordMarket(false);
            if (cmd.startsWith('claude plugin install')) recordPlugin(true);
            if (cmd.startsWith('claude plugin uninstall')) recordPlugin(false);
            return res;
          },
        }));

      beforeEach(() => addonManifest({ plugin: PLUGIN }));

      it('installs the plugin, then the dock entry, again on a repeat, and removes both', () => {
        assert.equal(recorded('install', root), true);
        assert.deepEqual(commands, [...installCmds(), dockAdd()]);
        assert.match(out.join('\n'), /with your rights:\n {4}a server Kanban starts\n {4}Claude Code plugin probe@probe-market, in your sessions/);
        assert.match(out.at(-1), /on the Kanban dock of every session[\s\S]*Start a new Claude Code session to use them/);
        const entries = config().addons;
        commands = [];
        assert.equal(recorded('install', 'probe'), true);
        assert.deepEqual(commands, [...installCmds(), dockAdd()]);
        assert.deepEqual(config().addons, entries);
        out = [];
        recorded('list');
        assert.match(out[0], / {2}dock add-on, probe@probe-market ok$/);
        commands = [];
        assert.equal(recorded('update', 'probe'), true);
        assert.deepEqual(commands, [...updateCmds(), `${dockAdd()} --existing`]);
        assert.match(out.at(-1), /Start a new Claude Code session to load plugin changes/);
        commands = [];
        assert.equal(recorded('remove', 'probe'), true);
        assert.deepEqual(commands, [dockRm(), ...uninstallCmds]);
        assert.match(out.at(-1), /no longer in Kanban[\s\S]*keeps its skills until you restart the session/);
        assert.deepEqual(config().addons, []);
      });

      it('puts it in one more session without installing the plugin again, unless the plugin is gone', () => {
        const other = '22222222-2222-4222-8222-222222222222';
        assert.equal(recorded('install', root, ...session), true);
        assert.deepEqual(commands, [...installCmds(), here()]);
        assert.match(out.at(-1), /of this session[\s\S]*Its skills are for every session/);
        commands = [];
        assert.equal(recorded('install', 'probe', '--scope', 'session', '--session', other), true);
        assert.deepEqual(commands, [here(other)]);
        recordPlugin(false);
        commands = [];
        assert.equal(recorded('install', 'probe', '--scope', 'session', '--session', other), true);
        assert.deepEqual(commands, [...installCmds(), here(other)]);
        out = [];
        recorded('list');
        assert.match(out[0], / {2}dock add-on, in single sessions or projects, probe@probe-market ok$/);
        commands = [];
        assert.equal(recorded('install', 'probe', '--from-sessions'), true);
        assert.deepEqual(commands, [kanbanCmd(`addon add --manifest "${root}" --global --offline --from-sessions`)]);
      });

      it('updates the plugin of an add-on in single sessions, then the places that have it', () => {
        recorded('install', root, ...session);
        commands = [];
        assert.equal(recorded('update', 'probe'), true);
        assert.deepEqual(commands, [...updateCmds(), dockUpdate()]);
        assert.match(out.at(-1), /load plugin changes\.$/);
      });

      it('takes the plugin out again when the dock step fails', () => {
        results[dockAdd()] = { ok: false, error: 'boom' };
        assert.equal(recorded('install', root), false);
        assert.deepEqual(commands, [...installCmds(), dockAdd(), ...uninstallCmds.slice(1)]);
        assert.match(out.join('\n'), /boom[\s\S]*Adding it to Kanban failed, so probe is not added/);
        assert.equal(config().addons, undefined);
      });

      it('takes out only what the run added when the dock step fails', () => {
        results[dockAdd()] = { ok: false, error: 'boom' };
        recordMarket(true);
        assert.equal(recorded('install', root), false);
        assert.deepEqual(commands.slice(installCmds().length + 1), ['claude plugin uninstall probe@probe-market']);
        recordPlugin(true);
        commands = [];
        assert.equal(recorded('install', root), false);
        assert.deepEqual(commands, [...installCmds(), dockAdd()]);
      });

      it('does not touch the dock when the plugin fails, and takes its marketplace out again', () => {
        results['claude plugin install probe@probe-market'] = { ok: false, error: 'boom' };
        assert.equal(recorded('install', root), false);
        assert.deepEqual(commands, [...installCmds(), 'claude plugin marketplace remove probe-market']);
        assert.match(out.join('\n'), /Plugin install failed, so probe is not added/);
        assert.equal(config().addons, undefined);
      });

      it('keeps the entry and the plugin when Kanban does not let it go', () => {
        recorded('install', root);
        results[dockRm()] = { ok: false, error: 'boom' };
        commands = [];
        assert.equal(recorded('remove', 'probe'), false);
        assert.deepEqual(commands, [dockRm()]);
        assert.match(out.at(-1), /Taking it out of Kanban failed in .+, so probe keeps its entry/);
        assert.equal(config().addons.length, 1);
      });

      it('names the plugin in the preview, and asks for an add-on whose only code is its plugin', () => {
        addonManifest({ plugin: PLUGIN, run: undefined });
        const before = rawConfig();
        assert.equal(ext('install', root, '--preview'), true);
        const about = JSON.parse(out.at(-1));
        assert.deepEqual([about.kind, about.skills, about.onlyPlugin, about.code], ['addon', true, false, ['Claude Code plugin probe@probe-market, in your sessions']]);
        const asked = [];
        assert.equal(runExt(['install', root], ctx({ ask: (q) => (asked.push(q), 'n') })), false);
        assert.deepEqual([asked.length, commands, rawConfig()], [1, [], before]);
      });

      for (const [why, plugin, message] of [
        ['a plugin that is not an object', 'probe', /addon\.json: plugin is not an object/],
        ['a marketplace outside the folder', { marketplace: '../x', name: 'probe' }, /addon\.json: plugin\.marketplace is outside/],
        ['a plugin that the marketplace does not list', { marketplace: 'plugin', name: 'other' }, /does not list plugin "other"/],
      ]) {
        it(`refuses ${why} before it runs anything`, () => {
          addonManifest({ plugin });
          assert.equal(ext('install', root), false);
          assert.match(out.join('\n'), message);
          assert.deepEqual([commands, config().addons], [[], undefined]);
        });
      }
    });

    describe('with a plugin, in two config dirs', () => {
      const OLD = 'probe@probe-market';
      const NEW = 'notes@probe-market';
      let other;
      const installsOf = (dir) => path.join(dir, 'plugins', 'installed_plugins.json');
      const plugins = (dir) => (fs.existsSync(installsOf(dir)) ? Object.keys(JSON.parse(fs.readFileSync(installsOf(dir), 'utf8')).plugins) : []);
      const setPlugins = (dir, ids) => writeJson(installsOf(dir), { plugins: Object.fromEntries(ids.map((id) => [id, [{ scope: 'user', version: '0.1.0' }]])) });
      const fakeClaude = (dir) => (cmd, env) => {
        const at = env?.CLAUDE_CONFIG_DIR ?? dir;
        const res = exec(cmd);
        const [, verb, id] = /^claude plugin (install|uninstall) (\S+)/.exec(cmd) ?? [];
        if (res.ok && verb) setPlugins(at, [...plugins(at).filter((p) => p !== id), ...(verb === 'install' ? [id] : [])]);
        return res;
      };
      const at = (dir, ...argv) => runExt(argv, ctx({ configDir: () => dir, exec: fakeClaude(dir) }));
      const setPlugin = (plugin) => {
        const file = path.join(root, 'addon.json');
        writeJson(file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), plugin });
      };
      const pluginNamed = (name) => {
        writeJson(path.join(marketDir(), '.claude-plugin', 'marketplace.json'), { name: 'probe-market', plugins: [{ name, source: './plugins/probe' }] });
        setPlugin({ marketplace: 'plugin', name });
      };
      const dropPlugin = () => setPlugin(undefined);

      beforeEach(() => {
        other = tmp('hub-ext-cfg2-');
        addonManifest({ plugin: PLUGIN });
        assert.equal(at(configDir, 'install', root), true);
        assert.equal(at(other, 'install', 'probe'), true);
      });
      afterEach(() => fs.rmSync(other, { recursive: true, force: true }));

      it('keeps the plugin and each config dir in the entry, and one removal clears them all', () => {
        assert.deepEqual([saved().addons[0].plugin, saved().addons[0].dirs], [OLD, [configDir, other]]);
        assert.deepEqual([plugins(configDir), plugins(other)], [[OLD], [OLD]]);
        commands = [];
        assert.equal(at(configDir, 'remove', 'probe'), true);
        assert.deepEqual([plugins(configDir), plugins(other)], [[], []]);
        assert.equal(commands.filter((c) => c === dockRm()).length, 2);
        assert.deepEqual(saved().addons, []);
      });

      it('keeps the entry when the removal fails in one config dir, and a second removal ends it', () => {
        results[`claude plugin uninstall ${OLD}`] = { ok: false, error: 'boom' };
        assert.equal(at(configDir, 'remove', 'probe'), false);
        assert.ok(out.at(-1).includes(`Plugin removal failed in ${other}, so probe keeps its entry`), out.at(-1));
        results = {};
        assert.equal(at(configDir, 'remove', 'probe'), true);
        assert.deepEqual([plugins(configDir), plugins(other)], [[], []]);
      });

      it('skips a config dir that is gone', () => {
        fs.rmSync(other, { recursive: true, force: true });
        assert.equal(at(configDir, 'remove', 'probe'), true);
        assert.equal(fs.existsSync(other), false);
      });

      it('updates the dock in each config dir, also one without the plugin, and shows what stayed as it was', () => {
        setPlugins(other, []);
        const note = 'Not updated: probe, a3 in session 11111111: it needs a value for {repo}';
        results[dockUpdate()] = { ok: true, output: `${note}\nUpdated probe in 1 place.` };
        const dirs = [];
        const run = ctx({ configDir: () => configDir, exec: fakeClaude(configDir) });
        assert.equal(runExt(['update', 'probe'], { ...run, execFile: (file, args, env) => (dirs.push(env.CLAUDE_CONFIG_DIR ?? configDir), execFile(file, args)) }), true);
        assert.deepEqual(dirs, [configDir, other]);
        assert.deepEqual(plugins(other), []);
        assert.equal(out.filter((l) => l.trim() === note).length, 2);
      });

      it('moves each config dir to the new plugin when an update renames it', () => {
        pluginNamed('notes');
        assert.equal(at(configDir, 'update', 'probe'), true);
        assert.deepEqual([plugins(configDir), plugins(other), saved().addons[0].plugin], [[NEW], [NEW], NEW]);
      });

      it('takes the plugin out of each config dir when an update drops it', () => {
        dropPlugin();
        assert.equal(at(configDir, 'update', 'probe'), true);
        assert.deepEqual([plugins(configDir), plugins(other)], [[], []]);
        assert.equal('plugin' in saved().addons[0], false);
        assert.deepEqual(saved().addons[0].dirs, [configDir, other]);
      });

      it('takes the old plugin out before the new one goes in', () => {
        pluginNamed('notes');
        commands = [];
        at(configDir, 'update', 'probe');
        const [gone, added] = [`claude plugin uninstall ${OLD}`, `claude plugin marketplace add "${marketDir()}"`].map((c) => commands.indexOf(c));
        assert.ok(gone >= 0 && gone < added, commands.join('\n'));
      });

      it('keeps the old plugin when the new marketplace name is taken', () => {
        writeJson(path.join(marketDir(), '.claude-plugin', 'marketplace.json'), { name: 'taken', plugins: [{ name: 'probe', source: './plugins/probe' }] });
        marketplaces = [{ name: 'taken', path: other }];
        assert.equal(at(configDir, 'update', 'probe'), false);
        assert.deepEqual([plugins(configDir), plugins(other), saved().addons[0].plugin], [[OLD], [OLD], OLD]);
      });

      it('adds a plugin that an update brings to each config dir', () => {
        dropPlugin();
        at(configDir, 'update', 'probe');
        pluginNamed('notes');
        assert.equal(at(configDir, 'update', 'probe'), true);
        assert.deepEqual([plugins(configDir), plugins(other)], [[NEW], [NEW]]);
      });

      for (const [where, fails] of [['the first', 1], ['the second', 2]]) {
        it(`keeps the old plugin on record when the move fails in ${where} config dir, so the next update ends it`, () => {
          pluginNamed('notes');
          let n = 0;
          Object.defineProperty(results, `claude plugin install ${NEW}`, { get: () => (++n === fails ? { ok: false, error: 'boom' } : undefined) });
          assert.equal(at(configDir, 'update', 'probe'), false);
          assert.equal(saved().addons[0].plugin, OLD);
          assert.equal(at(configDir, 'update', 'probe'), true);
          assert.deepEqual([plugins(configDir), plugins(other), saved().addons[0].plugin], [[NEW], [NEW], NEW]);
        });
      }

      it('removes the plugin by its record when the manifest is not readable', () => {
        fs.writeFileSync(path.join(root, 'addon.json'), '{');
        assert.equal(at(configDir, 'remove', 'probe'), true);
        assert.deepEqual([plugins(configDir), plugins(other)], [[], []]);
        assert.doesNotMatch(out.join('\n'), /plugin that it brought stays/);
      });

      it('looks in every config dir of the hub for an entry of an older hub', () => {
        const old = { ...saved(), configDirs: [configDir, other] };
        for (const key of ['plugin', 'dirs']) delete old.addons[0][key];
        writeJson(configFile(), old);
        assert.equal(at(configDir, 'remove', 'probe'), true);
        assert.deepEqual([plugins(configDir), plugins(other)], [[], []]);
      });
    });

    it('names the hooks and the MCP servers of a plugin in the question', () => {
      const about = () => {
        assert.equal(ext('install', root, '--preview'), true);
        return JSON.parse(out.at(-1));
      };
      addonManifest({ plugin: PLUGIN });
      const dir = path.join(marketDir(), 'plugins', 'probe');
      assert.deepEqual(about().plugin, { id: 'probe@probe-market', runs: [] });
      writeJson(path.join(dir, 'hooks', 'hooks.json'), {});
      assert.deepEqual(about().code[1], 'Claude Code plugin probe@probe-market with hooks, in your sessions');
      writeJson(path.join(dir, '.claude-plugin', 'plugin.json'), { name: 'probe', version: '0.1.0', mcpServers: { x: {} } });
      assert.deepEqual(about().plugin.runs, ['hooks', 'MCP servers']);
    });

    it('refuses a requires.hub that is not a version, and a hub that is too old', () => {
      for (const [hub, message] of [['>=1.50.0', /requires\.hub is not a version x\.y\.z/], ['1.50.0', /it needs hub 1\.50\.0, this hub is 1\.11\.0/]]) {
        addonManifest({ requires: { hub } });
        assert.equal(ext('install', root), false);
        assert.match(out.at(-1), message);
      }
      assert.deepEqual(commands, []);
    });

    it('refuses a folder with two main manifests', () => {
      const before = rawConfig();
      for (const [file, names] of [['mod.json', /has addon\.json and mod\.json\. An extension has one of them/], ['hub-app.json', /has hub-app\.json and addon\.json/]]) {
        writeJson(path.join(root, file), {});
        assert.equal(ext('install', root), false);
        assert.match(out.at(-1), names);
        fs.rmSync(path.join(root, file));
      }
      assert.deepEqual([commands, rawConfig()], [[], before]);
    });
  });

  const modManifest = (dir, fields) => {
    fs.rmSync(path.join(dir, 'hub-app.json'), { force: true });
    fs.writeFileSync(path.join(dir, 'hub.css'), 'body{}');
    fs.writeFileSync(path.join(dir, 'kanban.js'), '');
    writeJson(path.join(dir, 'mod.json'), {
      manifest: 1,
      kind: 'mod',
      id: 'probe',
      targets: { hub: { surface: 1, css: ['hub.css'] }, kanban: { surface: 1, js: ['kanban.js'] } },
      ...fields,
    });
  };

  describe('an app with a mod', () => {
    const files = (fields) => {
      manifest({ plugin: PLUGIN, mod: 'mod' });
      fs.mkdirSync(path.join(root, 'mod'), { recursive: true });
      modManifest(path.join(root, 'mod'), fields);
    };

    it('installs and removes as one entry, and names all its code in one question', () => {
      files();
      const asked = [];
      assert.equal(runExt(['install', root], ctx({ ask: (q) => (asked.push(q), 'y') })), true);
      assert.equal(asked.length, 1);
      assert.match(out.join('\n'), /a server the hub starts\n {4}Claude Code plugin probe@probe-market, in your sessions\n {4}JS in kanban/);
      assert.deepEqual(config(), { apps: [{ id: 'probe', path: root.replaceAll('\\', '/'), source: 'local' }] });
      assert.equal(ext('update', 'probe'), true);
      assert.match(out.join('\n'), /Restart the hub to load changes of its mod/);
      assert.equal(ext('remove', 'probe'), true);
      assert.deepEqual(config(), { apps: [] });
    });

    it('refuses a mod that is not valid before it installs the plugin', () => {
      files({ id: 'other' });
      assert.equal(ext('install', root), false);
      assert.match(out.join('\n'), /its id is other, not probe/);
      assert.deepEqual(commands, []);
      assert.equal(rawConfig(), null);
    });
  });

  describe('a mod', () => {
    let bundled;
    let answer;
    let asked;
    const ask = (q) => {
      asked.push(q);
      return answer;
    };
    const modExt = (...argv) => runExt(argv, ctx({ bundled, ask }));

    beforeEach(() => {
      answer = 'y';
      asked = [];
      bundled = tmp('hub-ext-bundled-');
      fs.mkdirSync(path.join(bundled, 'probe'));
      modManifest(path.join(bundled, 'probe'));
    });
    afterEach(() => fs.rmSync(bundled, { recursive: true, force: true }));

    it('installs a bundled mod by its id before the registry, lists, refuses update and removes it', () => {
      assert.equal(modExt('install', 'probe'), true);
      assert.deepEqual(config(), { mods: [{ id: 'probe', source: 'bundled' }] });
      assert.deepEqual(asked, [], 'the hub ships it, so it does not ask');
      assert.equal(modExt('install', 'probe'), true);
      assert.match(out.join('\n'), /probe is already in the hub/);
      out = [];
      assert.equal(modExt('list'), true);
      assert.deepEqual(out, ['  probe  bundled  mod']);
      assert.equal(modExt('update', 'probe'), false);
      assert.match(out.join('\n'), /updates when the hub does/);
      assert.equal(modExt('remove', 'probe'), true);
      assert.deepEqual(config().mods, []);
      assert.ok(fs.existsSync(path.join(bundled, 'probe', 'mod.json')));
      assert.deepEqual(commands, []);
    });

    it('previews a bundled mod, and refuses one that is in the hub', () => {
      assert.equal(modExt('install', 'probe', '--preview'), true);
      const about = JSON.parse(out.at(-1));
      assert.deepEqual([about.kind, about.source, about.code, about.sha], ['mod', 'bundled', ['JS in kanban'], undefined]);
      assert.equal(rawConfig(), null);
      assert.equal(modExt('install', 'probe'), true);
      assert.equal(modExt('install', 'probe', '--preview'), false);
    });

    it('links a mod folder into mods', () => {
      modManifest(root);
      assert.equal(modExt('install', root), true);
      assert.deepEqual(config().mods, [{ id: 'probe', path: root.replaceAll('\\', '/'), source: 'local' }]);
    });

    it('installs the plugin a mod brings, in each config dir, and removes both', () => {
      manifest({ plugin: PLUGIN });
      modManifest(root, { plugin: PLUGIN });
      assert.equal(modExt('install', root), true);
      assert.match(out.join('\n'), /with your rights:\n {4}Claude Code plugin probe@probe-market, in your sessions\n {4}JS in kanban/);
      assert.ok(commands.some((c) => c.includes('plugin install probe@probe-market')), commands.join('\n'));
      assert.deepEqual(config().mods.map((m) => m.id), ['probe']);
      commands = [];
      assert.equal(modExt('install', 'probe'), true);
      assert.ok(commands.some((c) => c.includes('plugin install probe@probe-market')), 'the id alone installs the plugin again');
      out = [];
      assert.equal(modExt('list'), true);
      assert.match(out.join('\n'), /probe@probe-market missing/);
      assert.equal(modExt('update', 'probe'), true);
      assert.match(out.join('\n'), /Start a new Claude Code session/);
      commands = [];
      assert.equal(modExt('remove', 'probe'), true);
      assert.ok(commands.some((c) => c.includes('plugin uninstall probe@probe-market')), commands.join('\n'));
      assert.deepEqual(config().mods, []);
    });

    it('asks for a new session, not a hub restart, for a mod that brings only skills', () => {
      manifest({ plugin: PLUGIN });
      modManifest(root, { plugin: PLUGIN, targets: {} });
      for (const args of [['install', root], ['update', 'probe'], ['remove', 'probe']]) {
        out = [];
        assert.equal(modExt(...args), true);
        assert.match(out.join('\n'), /Claude Code session/, args[0]);
        assert.doesNotMatch(out.join('\n'), /Restart the hub/, args[0]);
      }
    });

    it('refuses a mod whose plugin is not in the folder, and writes nothing', () => {
      modManifest(root, { plugin: { marketplace: '../x', name: 'probe' } });
      assert.equal(modExt('install', root), false);
      assert.match(out.join('\n'), /plugin\.marketplace is outside/);
      assert.deepEqual(commands, []);
      assert.equal(rawConfig(), null);
    });

    it('takes JS for the hub page', () => {
      modManifest(root, { targets: { hub: { surface: 1, css: ['hub.css'], js: ['kanban.js'] } } });
      assert.equal(modExt('install', root), true);
      assert.deepEqual(config().mods.map((m) => m.id), ['probe']);
    });

    it('asks before a mod folder runs code, and installs nothing on no', () => {
      modManifest(root);
      answer = 'n';
      assert.equal(modExt('install', root), false);
      assert.deepEqual(asked, ['  Install it? [y/N] ']);
      const linked = root.replaceAll('\\', '/');
      assert.ok(out.includes(`\n  probe from ${linked}`));
      assert.ok(out.includes('  It runs with your rights:\n    JS in kanban'));
      assert.match(out.join('\n'), /probe is not installed/);
      assert.equal(rawConfig(), null);
    });

    it('refuses with no terminal to ask on, unless --yes', () => {
      modManifest(root);
      answer = null;
      assert.equal(modExt('install', root), false);
      assert.match(out.join('\n'), /Pass --yes to install it/);
      asked = [];
      assert.equal(modExt('install', root, '--yes'), true);
      assert.deepEqual(asked, []);
      assert.deepEqual(config().mods.map((m) => m.id), ['probe']);
    });

    it('asks nothing for a mod with CSS only', () => {
      modManifest(root, { targets: { hub: { surface: 1, css: ['hub.css'] } } });
      answer = 'n';
      assert.equal(modExt('install', root), true);
      assert.deepEqual(asked, []);
    });

    for (const [why, fields, message] of [
      ['a file outside the folder', { targets: { kanban: { surface: 1, css: ['../x.css'] } } }, /is not a relative \.css path/],
      ['a missing file', { targets: { kanban: { surface: 1, css: ['gone.css'] } } }, /gone\.css is not found/],
      ['a wrong extension', { targets: { kanban: { surface: 1, css: ['kanban.js'] } } }, /is not a relative \.css path/],
      ['a target with no surface version', { targets: { kanban: { css: ['hub.css'] } } }, /targets\.kanban\.surface must be the version/],
    ]) {
      it(`refuses ${why} and writes nothing`, () => {
        modManifest(root, fields);
        assert.equal(modExt('install', root), false);
        assert.match(out.join('\n'), message);
        assert.equal(rawConfig(), null);
      });
    }
  });

  it('prints the usage for an unknown command or option', () => {
    assert.equal(ext('nope'), false);
    assert.match(out.join('\n'), /Usage: claude-code-hub ext/);
    assert.equal(ext('install', root, '--nope'), false);
    assert.match(out.join('\n'), /Unknown option '--nope'/);
  });
});
