const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createExtCatalog } = require('../lib/ext-catalog');
const { createHubExtensions } = require('../lib/hub-extensions');

const DIR = 'C:/claude';
const SHA = 'a'.repeat(40);

describe('hub extensions of the + list', () => {
  let hubDir;
  let config;
  let started;
  let calls;
  let result;
  let brings;
  let stopped;
  let toolState;

  const registry = [
    { id: 'notes', name: 'Notes', kind: 'app', source: 'github:o/r/notes', tagline: 'Writes', plugin: 'notes' },
    { id: 'snow', name: 'Snow', kind: 'mod', theme: true, mod: ['hub'], source: 'github:o/r/snow' },
    { id: 'ink', name: 'Ink', kind: 'mod', theme: true, mod: [], source: 'github:o/r/ink' },
    { id: 'voice', name: 'Voice', kind: 'feature', source: 'github:o/r/voice' },
    { id: 'cost', name: 'Cost skill', kind: 'skill', source: 'github:o/r/cost', pluginId: 'c@c' },
    { id: 'review', name: 'Review', kind: 'addon', source: 'github:o/r/review' },
  ];
  const write = (id, file, manifest) => {
    fs.mkdirSync(path.join(hubDir, id), { recursive: true });
    fs.writeFileSync(path.join(hubDir, id, file), JSON.stringify(manifest));
  };
  const addNotes = (more) => {
    write('notes', 'hub-app.json', { manifest: 1, id: 'notes', name: 'Notes', run: { entry: 's.js' } });
    config.apps.push({ id: 'notes', path: 'notes', source: 'github:o/r/notes', sha: SHA, ...more });
  };
  const addReview = (more) => {
    write('review', 'addon.json', { manifest: 1, kind: 'addon', id: 'review', url: 'http://localhost:1/' });
    config.addons = [{ id: 'review', path: 'review', source: 'local', ...more }];
  };
  let clock = 0;
  let onRun;
  const make = (more) => {
    const run = async (args) => {
      if (args.includes('--preview')) return brings[args[2]] ? { ok: true, output: JSON.stringify(brings[args[2]]) } : { ok: false, output: `no ${args[2]}` };
      calls.push(args);
      onRun?.(args);
      return result;
    };
    const catalog = createExtCatalog({
      run,
      registry: 'https://site.test/r.json',
      fetch: async () => new Response(JSON.stringify({ extensions: registry })),
      now: () => clock,
    });
    return createHubExtensions({
      hubDir,
      readConfig: () => config,
      started,
      modsOff: false,
      catalog,
      run,
      toolPlugins: () => () => toolState,
      addonUsage: async () => ({ every: false, sessions: 3 }),
      stopApp: async (id) => stopped.push(id),
      startApp: async (id) => stopped.push(`${id} again`),
      ...more,
    });
  };
  const list = (h, reg = registry) => h.list({ dir: DIR, list: reg });
  const rowOf = (r, id) => r.hub.find((x) => x.id === id);
  const refused = async (promise, status) => {
    const err = await promise.then(() => assert.fail('not refused'), (e) => e);
    assert.equal(err.status, status, err.message);
    return err.body;
  };

  beforeEach(() => {
    hubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-hubext-'));
    config = { apps: [{ id: 'kanban' }], mods: [] };
    started = structuredClone(config);
    calls = [];
    stopped = [];
    toolState = 'missing';
    result = { ok: true, output: '' };
    brings = {
      notes: { kind: 'app', code: ['a server the hub starts'], looks: [], skills: true, source: 'github:o/r/notes', target: 'github:o/r/notes', sha: SHA },
      voice: { kind: 'feature', code: [], looks: [], notes: ['Hex is not installed.'] },
    };
  });
  afterEach(() => fs.rmSync(hubDir, { recursive: true, force: true }));

  it('lists every kind but add-ons, and an installed skill of a built-in tool as removable', () => {
    toolState = 'ok';
    const r = list(make());
    assert.deepEqual(r.hub.map((x) => [x.id, x.kind, x.installed, x.removable, x.theme, x.skills, x.changesUi]), [
      ['notes', 'app', false, false, false, true, false],
      ['snow', 'mod', false, false, true, false, true],
      ['ink', 'mod', false, false, true, false, false],
      ['voice', 'feature', false, false, false, false, false],
      ['cost', 'skill', true, true, false, false, false],
    ]);
    assert.deepEqual(r.restart, []);
    toolState = 'missing';
    assert.deepEqual([rowOf(list(make()), 'cost').installed, rowOf(list(make()), 'cost').removable], [false, false]);
  });

  it('keeps what is installed when the registry does not answer', () => {
    addNotes();
    config.voice = { enabled: true };
    assert.deepEqual(list(make(), []).hub.map((x) => [x.id, x.name, x.installed, x.removable]), [['notes', 'Notes', true, true], ['voice', 'Voice control', true, true]]);
  });

  it('names what waits for a restart, and nothing after an install that was taken back', () => {
    const h = make();
    addNotes();
    config.voice = { enabled: true };
    assert.deepEqual([list(h).restart, rowOf(list(h), 'notes').waits], [['notes', 'voice'], true]);
    config.apps.pop();
    config.voice.enabled = false;
    assert.deepEqual(list(h).restart, []);
    addNotes();
    started = structuredClone(config);
    assert.deepEqual(list(make()).restart, [], 'the restarted hub loaded it');
    config.apps.at(-1).sha = 'b'.repeat(40);
    assert.deepEqual(list(make()).restart, ['notes'], 'another commit is another code');
  });

  it('does not wait for a mod that a hub without mods would not load', () => {
    config.mods.push({ id: 'snow', source: 'bundled' });
    const r = list(make({ modsOff: true }));
    assert.deepEqual([r.restart, rowOf(r, 'snow').off], [[], true]);
    assert.deepEqual(list(make()).restart, ['snow']);
  });

  it('does not wait for a mod that brings only skills, added or removed', () => {
    write('talk', 'mod.json', { manifest: 1, kind: 'mod', id: 'talk', targets: {}, plugin: { marketplace: '.', name: 'talk' } });
    fs.mkdirSync(path.join(hubDir, 'talk', '.claude-plugin'));
    write('talk', '.claude-plugin/marketplace.json', { name: 'm', plugins: [{ name: 'talk', source: './p' }] });
    config.mods.push({ id: 'talk', path: 'talk', source: 'local' });
    const added = list(make());
    assert.deepEqual([added.restart, rowOf(added, 'talk').installed, rowOf(added, 'talk').waits], [[], true, false]);

    started = structuredClone(config);
    config.mods.pop();
    fs.rmSync(path.join(hubDir, 'talk'), { recursive: true });
    assert.deepEqual(list(make({ idleMods: new Set(['talk']) })).restart, []);
    assert.deepEqual(list(make()).restart, ['talk'], 'the running hub loaded something of it');
  });

  it('installs the commit it showed, only after the confirm', async () => {
    const h = make();
    const body = await refused(h.install({ dir: DIR, id: 'notes' }), 409);
    assert.deepEqual([body.code, body.brings.code, body.brings.sha], ['confirm', ['a server the hub starts'], SHA]);
    for (const shown of [true, 'yes']) await refused(h.install({ dir: DIR, id: 'notes', shown }), 409);
    assert.deepEqual(calls, []);
    await h.install({ dir: DIR, id: 'notes', shown: body.shown });
    assert.deepEqual(calls, [['ext', 'install', 'github:o/r/notes', '--at', SHA, '--yes', '--dir', DIR]]);
    const voice = await refused(h.install({ dir: DIR, id: 'voice' }), 409);
    assert.deepEqual(voice.brings.notes, ['Hex is not installed.']);
    await h.install({ dir: DIR, id: 'voice', shown: voice.shown });
    assert.deepEqual(calls[1], ['ext', 'install', 'voice', '--yes', '--dir', DIR]);
  });

  it('refuses the confirm of a commit that another window has since seen replaced', async () => {
    const h = make();
    const ask = (shown) => refused(h.install({ dir: DIR, id: 'notes', shown }), 409);
    const old = await ask();
    clock += 11 * 60_000;
    brings.notes = { ...brings.notes, sha: 'b'.repeat(40) };
    const other = await ask();
    assert.equal((await ask(old.shown)).brings.sha, 'b'.repeat(40));
    assert.deepEqual(calls, []);
    await h.install({ dir: DIR, id: 'notes', shown: other.shown });
    assert.equal(calls[0][4], 'b'.repeat(40));
  });

  it('starts an app again when it comes back with the code that the hub loaded', async () => {
    addNotes();
    const entry = config.apps.find((e) => e.id === 'notes');
    started.apps = [entry];
    onRun = ([, verb]) => {
      config.apps = verb === 'install' ? [entry] : [];
    };
    const h = make();
    await h.remove({ dir: DIR, id: 'notes', confirm: true });
    assert.deepEqual(list(h).restart, ['notes']);
    const { shown } = await refused(h.install({ dir: DIR, id: 'notes' }), 409);
    await h.install({ dir: DIR, id: 'notes', shown });
    onRun = null;
    assert.deepEqual(stopped, ['notes', 'notes again']);
  });

  it('takes only an id of the registry that is not installed, and passes on the reason of a refusal', async () => {
    const h = make();
    for (const id of ['C:/x', 'github:o/r', '--yes', undefined]) await refused(h.install({ dir: DIR, id }), 400);
    await refused(h.install({ dir: DIR, id: 'review' }), 404);
    await refused(h.install({ dir: DIR, id: 'gone' }), 404);
    assert.equal((await refused(h.install({ dir: DIR, id: 'snow' }), 500)).error, 'no snow');
    addNotes();
    assert.match((await refused(h.install({ dir: DIR, id: 'notes' }), 409)).error, /already installed/);
    assert.deepEqual(calls, []);
  });

  it('says what goes and what stays, then stops the app and removes it', async () => {
    addNotes();
    const h = make();
    const body = await refused(h.remove({ dir: DIR, id: 'notes' }), 409);
    assert.deepEqual([body.code, body.goes.code, body.goes.copy, body.stays.folder], ['confirm', ['a server the hub starts'], true, null]);
    assert.deepEqual([calls, stopped], [[], []]);
    await h.remove({ dir: DIR, id: 'notes', confirm: true });
    assert.deepEqual([calls, stopped], [[['ext', 'remove', 'notes', '--dir', DIR]], ['notes']]);
    result = { ok: false, output: 'claude failed' };
    assert.equal((await refused(h.remove({ dir: DIR, id: 'notes', confirm: true }), 500)).error, 'claude failed');
    assert.deepEqual(stopped, ['notes', 'notes', 'notes again'], 'a failed removal leaves the app running');
  });

  it('counts the sessions of an add-on, and keeps a linked folder', async () => {
    addReview();
    config.configDirs = [DIR, 'C:/work'];
    const { goes, stays } = await refused(make().remove({ dir: DIR, id: 'review' }), 409);
    assert.deepEqual([goes.kind, goes.usage, goes.copy, goes.otherDirs, stays], ['addon', { every: false, sessions: 3 }, false, true, { folder: 'review' }]);
  });

  it('names the plugin of an add-on among what goes', async () => {
    addReview();
    write('review', 'addon.json', { manifest: 1, kind: 'addon', id: 'review', url: 'http://localhost:1/', plugin: { marketplace: '.', name: 'p' } });
    write('review/.claude-plugin', 'marketplace.json', { name: 'm', plugins: [{ name: 'p', source: './p' }] });
    const { goes } = await refused(make().remove({ dir: DIR, id: 'review' }), 409);
    assert.deepEqual(goes.code, ['Claude Code plugin p@m, in your sessions']);
  });

  it('removes the skill of a built-in tool and leaves the tool running', async () => {
    toolState = 'ok';
    config.configDirs = [DIR, 'C:/work'];
    const h = make();
    const { goes, stays } = await refused(h.remove({ dir: DIR, id: 'cost' }), 409);
    assert.deepEqual([goes.kind, stays.otherDirs, calls], ['skill', true, []]);
    await h.remove({ dir: DIR, id: 'cost', confirm: true });
    assert.deepEqual([calls, stopped, list(h).restart], [[['ext', 'remove', 'cost', '--dir', DIR]], [], []]);
    result = { ok: false, output: 'claude failed' };
    assert.equal((await refused(h.remove({ dir: DIR, id: 'cost', confirm: true }), 500)).error, 'claude failed');
  });

  it('never removes a built-in tool, an entry that ext did not write, or what is not there', async () => {
    const h = make();
    await refused(h.remove({ dir: DIR, id: 'cost', confirm: true }), 404);
    toolState = 'ok';
    await refused(h.remove({ dir: DIR, id: 'kanban', confirm: true }), 404);
    config.apps.push({ id: 'mine', path: 'mine' });
    for (const id of ['mine', 'voice', 'gone']) await refused(h.remove({ dir: DIR, id, confirm: true }), 404);
    assert.deepEqual(calls, []);
  });
});
