const { describe, it, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAddonPicker } = require('../lib/addon-picker');
const { HUB_ROOT } = require('../lib/apps');
const { runExt, localExtensions } = require('../lib/ext');
const { createExtCatalog } = require('../lib/ext-catalog');
const { writeConfigFile: writeJson } = require('../lib/hub-config');
const { createHubExtensions } = require('../lib/hub-extensions');

const S1 = '11111111-1111-4111-8111-111111111111';
const ROOT = path.resolve('/x');
const slashed = (p) => p.replaceAll('\\', '/');

describe('registered folders', () => {
  let base;
  let hubDir;
  let configDir;
  let mine;
  let out;
  let commands;
  let onBoard;
  let registry;
  let answer;

  const exec = (cmd) => {
    commands.push(cmd);
    return { ok: true, output: cmd.endsWith('--json') ? '[]' : '' };
  };
  const execFile = (_file, args) => exec(args.slice(1).join(' '));
  const ctx = () => ({ hubDir, configDir: () => configDir, hubVersion: '1.50.0', nodeVersion: '22.13.0', exec, execFile, registry: path.join(base, 'registry.json'), ask: () => answer });
  const ext = (...argv) => {
    out = [];
    return runExt(argv, ctx());
  };
  const text = () => out.join('\n');
  const configFile = () => path.join(hubDir, 'config.json');
  const readConfig = () => JSON.parse(fs.readFileSync(configFile(), 'utf8'));
  const setConfig = (more) => writeJson(configFile(), { ...readConfig(), ...more });
  const at = (...names) => slashed(path.join(mine, ...names));

  const addon = (dir, more) => writeJson(path.join(dir, 'addon.json'), { kind: 'addon', id: 'review', title: 'Review', icon: 'R', url: 'http://localhost:1/?r={root}', run: 'node server.js', settings: [{ key: 'root', type: 'folder', label: 'Notes', required: true }], listing: { tagline: 'Reviews' }, ...more });
  const mod = (dir, more) => writeJson(path.join(dir, 'mod.json'), { kind: 'mod', id: 'snow', title: 'Snow', themes: [{ id: 'snow' }], targets: {}, ...more });
  const app = (dir, more) => writeJson(path.join(dir, 'hub-app.json'), { manifest: 1, id: 'notes', name: 'Notes', run: { entry: 's.js' }, ...more });
  const plugin = (dir) => {
    writeJson(path.join(dir, '.claude-plugin', 'marketplace.json'), { name: 'm', plugins: [{ name: 'talk', source: './p' }] });
    return { plugin: { marketplace: '.', name: 'talk' } };
  };
  const listed = (id, kind) => ({ id, name: `${id} of the registry`, kind, source: `github:o/r/${id}` });

  function plus() {
    const run = async (args) => {
      const ok = ext(...args.slice(1));
      return { ok, output: text() };
    };
    const catalog = createExtCatalog({
      run,
      local: () => localExtensions(readConfig(), hubDir),
      registry: 'https://site.test/r.json',
      fetch: async () => {
        if (!registry) throw new Error('ENOTFOUND');
        return new Response(JSON.stringify({ extensions: registry }));
      },
    });
    const addons = createAddonPicker({ hubDir, readConfig, catalog, board: async () => ({ addons: onBoard }) });
    const hub = createHubExtensions({ hubDir, readConfig, started: readConfig(), modsOff: false, catalog, run, toolPlugins: () => () => 'missing', addonUsage: addons.usage, stopApp: async () => {}, startApp: async () => {} });
    const rows = async (wait = true) => {
      const found = await catalog.list(wait);
      const { addons: session } = await addons.list({ dir: configDir, session: S1, wait });
      return [...session, ...hub.list({ dir: configDir, list: found.list }).hub];
    };
    const add = (more) => addons.add({ dir: configDir, ref: 'ext:review', scope: 'global', session: S1, set: { root: ROOT }, ...more });
    return { catalog, hub, rows, add };
  }
  const brief = (rows) => rows.map((r) => [r.ref, r.name, r.local === true, r.installed]);
  const refused = async (promise, status) => {
    const err = await promise.then(() => assert.fail('not refused'), (e) => e);
    assert.equal(err.status, status, err.message);
    return err.body;
  };

  beforeEach(() => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-register-')));
    [hubDir, configDir, mine] = ['hub', 'cfg', 'mine'].map((n) => path.join(base, n));
    for (const dir of [hubDir, configDir, mine]) fs.mkdirSync(dir);
    writeJson(path.join(base, 'kanban', 'package.json'), { name: 'claude-code-kanban', bin: 'server.js' });
    writeJson(configFile(), { apps: [{ id: 'kanban', path: path.join(base, 'kanban') }] });
    [out, commands, onBoard, registry, answer] = [[], [], [], [], 'y'];
    mock.method(console, 'log', (...a) => out.push(a.join(' ')));
    mock.method(console, 'error', (...a) => out.push(a.join(' ')));
  });
  afterEach(() => {
    mock.restoreAll();
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('registers a folder once, prints what is in it, and runs nothing', () => {
    addon(at('review'));
    mod(at('snow'));
    app(at('notes'));
    addon(at('deep', 'er'), { id: 'deep' });
    assert.equal(ext('register', path.join(mine, 'snow', '..')), true);
    assert.match(text(), /is registered\.\n {4}notes {2}app\n {4}review {2}add-on\n {4}snow {2}mod\n/);
    assert.deepEqual(readConfig().extFolders, [slashed(mine)]);
    const before = fs.readFileSync(configFile(), 'utf8');
    assert.equal(ext('register', mine), true);
    assert.match(text(), /already registered/);
    assert.equal(fs.readFileSync(configFile(), 'utf8'), before);
    assert.deepEqual(commands, []);
  });

  it('takes a folder with no extension, and refuses a path that is no folder', () => {
    assert.equal(ext('register', mine), true);
    assert.match(text(), /has no extension yet/);
    fs.writeFileSync(path.join(base, 'file'), '');
    for (const bad of [path.join(base, 'file'), path.join(base, 'gone')]) {
      assert.equal(ext('register', bad), false);
      assert.match(text(), /is not a folder/);
    }
    assert.equal(ext('register'), false);
    assert.deepEqual(readConfig().extFolders, [slashed(mine)]);
  });

  it('reads a folder that is an extension as that one only', () => {
    addon(mine);
    mod(at('snow'));
    ext('register', mine);
    assert.deepEqual(localExtensions(readConfig(), hubDir).items.map((l) => [l.id, l.path]), [['review', slashed(mine)]]);
  });

  it('unregisters a folder, also one that is deleted, and keeps what is installed from it', () => {
    mod(at('snow'));
    ext('register', mine);
    assert.equal(ext('install', 'snow'), true);
    assert.equal(ext('unregister', process.platform === 'win32' ? mine.toUpperCase() : mine), true);
    assert.deepEqual([readConfig().extFolders, readConfig().mods.map((e) => e.id)], [[], ['snow']]);
    assert.equal(ext('unregister', mine), false);
    assert.match(text(), /is not registered/);

    ext('register', mine);
    fs.rmSync(mine, { recursive: true });
    assert.equal(ext('unregister', mine), true);
    setConfig({ extFolders: ['~/as-saved'] });
    assert.equal(ext('unregister', '~/as-saved'), true);
    assert.deepEqual(readConfig().extFolders, []);
  });

  it('lists each folder with what is not installed and what is left out, and why', () => {
    mod(at('snow'));
    addon(at('review'));
    addon(at('broken'), { id: 'Not An Id' });
    app(at('two'));
    mod(at('two'));
    mod(at('cost'), { id: 'cost' });
    mod(at('voice'), { id: 'voice' });
    mod(at('xmas'), { id: 'xmas' });
    const second = path.join(base, 'second');
    addon(path.join(second, 'review'));
    ext('register', mine);
    ext('register', second);
    setConfig({ extFolders: [...readConfig().extFolders, slashed(path.join(base, 'later'))] });
    assert.equal(ext('list'), true);
    assert.match(text(), /No extensions\./);
    for (const line of [
      /review {2}add-on {2}not installed/,
      /snow {2}mod {2}not installed/,
      /Left out: .*addon\.json: an add-on manifest needs/,
      /Left out: .*two has hub-app\.json and mod\.json/,
      /cost in .*: a built-in app has this id/,
      /voice in .*: a feature of the hub has this id/,
      /xmas in .*: an extension that ships with the hub has this id/,
      /review in .*second\/review: .*mine\/review has the same id and comes first/,
      /later {2}not found/,
    ])
      assert.match(text(), line);
    ext('install', 'snow');
    ext('list');
    assert.match(text(), /snow {2}local .*mine\/snow/);
    assert.doesNotMatch(text(), /snow {2}mod {2}not installed/);
  });

  it('installs by id from a registered folder without the registry, and names the folder in the question', () => {
    addon(at('review'));
    ext('register', mine);
    answer = 'n';
    assert.equal(ext('install', 'review', '--set', `root=${ROOT}`), false);
    assert.ok(text().includes(`review from ${at('review')}`));
    answer = 'y';
    assert.equal(ext('install', 'review', '--set', `root=${ROOT}`), true, text());
    const [entry] = readConfig().addons;
    assert.deepEqual([entry.id, entry.source, entry.path], ['review', 'local', at('review')]);
    assert.equal(ext('install', 'other'), false);
    assert.match(text(), /Cannot read the registry/);
  });

  it('refuses the id of a feature by path, and takes the id of a bundled mod', () => {
    mod(at('voice'), { id: 'voice' });
    mod(at('xmas'), { id: 'xmas' });
    for (const flag of ['--yes', '--preview']) {
      assert.equal(ext('install', at('voice'), flag), false);
      assert.match(text(), /Cannot install voice: a feature of the hub has this id/);
    }
    assert.equal(readConfig().mods, undefined);
    assert.equal(ext('install', at('xmas'), '--yes'), true, text());
    assert.deepEqual(readConfig().mods.map((e) => e.path), [at('xmas')]);
  });

  it('gives the rows the fields of a registry item, for each kind', () => {
    addon(at('review'), plugin(at('review')));
    mod(at('snow'));
    app(at('notes'), { name: { not: 'text' } });
    ext('register', mine);
    const { items } = localExtensions(readConfig(), hubDir);
    assert.deepEqual(items, [
      { id: 'notes', kind: 'app', name: 'notes', tagline: null, theme: false, plugin: null, source: 'local', path: at('notes'), local: true },
      { id: 'review', kind: 'addon', name: 'Review', tagline: 'Reviews', theme: false, plugin: 'talk', icon: 'R', place: 'rail', settings: [{ key: 'root', type: 'folder', label: 'Notes', required: true }], url: 'http://localhost:1/?r={root}', source: 'local', path: at('review'), local: true },
      { id: 'snow', kind: 'mod', name: 'Snow', tagline: null, theme: true, plugin: null, mod: [], source: 'local', path: at('snow'), local: true },
    ]);
  });

  it('shows local rows while the registry loads and when it fails', async () => {
    addon(at('review'));
    mod(at('snow'));
    ext('register', mine);
    registry = null;
    const { rows, catalog } = plus();
    const want = [['ext:review', 'Review', true, false], ['hub:snow', 'Snow', true, false]];
    assert.deepEqual(brief(await rows(false)), want);
    assert.deepEqual(brief(await rows(true)), want);
    assert.equal((await catalog.list(true)).state, 'failed');
    assert.equal((await catalog.find('review', () => true)).path, at('review'));
  });

  it('gives no row and no error for a missing folder or a bad manifest, and none twice', async () => {
    fs.mkdirSync(at('bad'));
    fs.writeFileSync(at('bad', 'mod.json'), '{');
    addon(at('no-url'), { id: 'no-url', url: undefined });
    setConfig({ extFolders: [slashed(mine), slashed(path.join(base, 'later')), 7] });
    onBoard = [{ id: 'a1', key: null, url: 'http://localhost:9/', title: 'Other', needs: [], global: null, here: null, sessions: 1, place: 'rail' }];
    assert.deepEqual((await plus().rows()).map((r) => r.ref), ['ext:no-url', 'board:a1']);
  });

  it('hides the registry item of the same id, whatever its kind', async () => {
    mod(at('review'), { id: 'review', title: 'My review' });
    registry = [listed('review', 'addon'), listed('snow', 'mod')];
    ext('register', mine);
    const { rows, add } = plus();
    assert.deepEqual(brief(await rows()), [['hub:review', 'My review', true, false], ['hub:snow', 'snow of the registry', false, false]]);
    await refused(add(), 404);
    registry = null;
    await refused(plus().add(), 404);
    registry = [listed('review', 'addon'), listed('snow', 'mod')];
    ext('unregister', mine);
    assert.deepEqual((await rows()).map((r) => r.ref), ['ext:review', 'hub:snow']);
  });

  it('puts what is installed from another place before the folder, in one row', async () => {
    mod(at('review'), { id: 'review' });
    addon(path.join(base, 'other'));
    registry = [listed('review', 'mod')];
    ext('register', mine);
    assert.equal(ext('install', path.join(base, 'other'), '--set', 'root=x'), true, text());
    assert.deepEqual(brief(await plus().rows()), [['ext:review', 'Review', false, true]]);
    ext('list');
    assert.match(text(), /Left out: review in .*: it is installed from .*other/);
  });

  it('keeps one row when an installed folder changes its kind', async () => {
    mod(at('snow'));
    ext('register', mine);
    ext('install', 'snow');
    fs.rmSync(at('snow', 'mod.json'));
    addon(at('snow'), { id: 'snow' });
    assert.deepEqual((await plus().rows()).map((r) => [r.ref, r.installed]), [['hub:snow', true]]);
  });

  it('installs an add-on by its path after a confirm that covers what runs, and gives the row back after an uninstall', async () => {
    addon(at('review'), plugin(at('review')));
    ext('register', mine);
    const { add, rows, hub } = plus();
    const first = await refused(add(), 409);
    assert.deepEqual([first.ask, first.run, first.source, first.plugin.id], [['first'], 'node server.js', at('review'), 'talk@m']);

    addon(at('review'), { ...plugin(at('review')), run: 'node other.js' });
    const again = await refused(add({ confirm: ['first'], shown: first.shown }), 409);
    assert.equal(again.run, 'node other.js');
    assert.equal(readConfig().addons, undefined);

    commands = [];
    await add({ confirm: ['first'], shown: again.shown });
    assert.ok(commands.includes(`addon add --manifest ${path.join(mine, 'review')} --global --offline --set root=${ROOT}`), commands.join('\n'));
    assert.ok(commands.includes('claude plugin install talk@m'));
    assert.deepEqual([readConfig().addons[0].source, readConfig().addons[0].path], ['local', at('review')]);
    assert.deepEqual(brief(await rows()), [['ext:review', 'Review', true, true]]);

    await hub.remove({ dir: configDir, id: 'review', confirm: true });
    assert.deepEqual(brief(await rows()), [['ext:review', 'Review', true, false]]);
    assert.ok(fs.existsSync(at('review', 'addon.json')));
  });

  it('installs a mod and an app of the folder from the hub group', async () => {
    mod(at('snow'));
    app(at('notes'));
    ext('register', mine);
    const { hub, rows } = plus();
    for (const id of ['snow', 'notes']) {
      const { shown, brings } = await refused(hub.install({ dir: configDir, id }), 409);
      assert.equal(brings.source, at(id));
      await hub.install({ dir: configDir, id, shown });
    }
    assert.deepEqual([...readConfig().mods, ...readConfig().apps.slice(1)].map((e) => [e.id, e.source, e.path]), [['snow', 'local', at('snow')], ['notes', 'local', at('notes')]]);
    assert.deepEqual((await rows()).map((r) => [r.id, r.local, r.installed, r.waits]), [['notes', true, true, true], ['snow', true, true, true]]);
  });

  it('a hub start keeps the folders in config.json', () => {
    const off = ['kanban', 'marketplace', 'cost', 'memory'].map((id) => ({ id, enabled: false }));
    writeJson(configFile(), { apps: off, extFolders: [slashed(mine)] });
    const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir, CLAUDE_HUB_NO_UPDATE_CHECK: '1' };
    const r = spawnSync(process.execPath, [path.join(HUB_ROOT, 'server.js'), '--hub-dir', hubDir, '--port', '0'], { encoding: 'utf8', timeout: 20_000, env });
    assert.match(r.stderr, /Every app is disabled/, r.stdout);
    assert.deepEqual([readConfig().activeConfigDir, readConfig().extFolders], [configDir, [slashed(mine)]]);
  });
});
