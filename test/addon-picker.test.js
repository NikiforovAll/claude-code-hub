const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAddonPicker } = require('../lib/addon-picker');
const { createExtCatalog } = require('../lib/ext-catalog');

const S1 = '11111111-1111-4111-8111-111111111111';
const DIR = 'C:/claude';
const SHA = 'a'.repeat(40);

describe('add-on picker', () => {
  let hubDir;
  let config;
  let rows;
  let project;
  let calls;
  let fetched;
  let web;
  let clock;
  let result;
  let brings;

  const listed = (id, more) => ({ id, name: id, kind: 'addon', source: `github:o/r/${id}`, tagline: `About ${id}`, ...more });
  const manifest = (id, more) => ({ kind: 'addon', id, title: id, url: 'http://localhost:1/?s={sessionId}', run: 'node server.js', ...more });
  const boardRow = (id, key, more) => ({ id, key, url: `http://localhost:9/${id}`, title: key ?? id, icon: null, place: 'rail', needs: [], global: null, here: null, sessions: 0, ...more });
  const REGISTRY = 'https://site.test/extensions.json';
  const FOLDER = path.resolve('/work/a b" & c');
  const ROOT = { key: 'root', type: 'folder', label: 'Notes', help: 'Notes folder', required: true };
  const withRoot = { url: 'http://localhost:1/?root={root}', settings: [ROOT, { key: 'view', type: 'text', label: 'View' }] };
  const raw = (id, ref = 'HEAD') => `https://raw.test/o/r/${ref}/${id}/addon.json`;
  const installed = (id, more) => {
    const root = path.join(hubDir, id);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'addon.json'), JSON.stringify(manifest(id, more?.manifest)));
    config.addons.push({ id, path: id, source: `github:o/r/${id}`, ...more?.entry });
  };
  const run = async (args, where) => {
    if (!args.includes('--preview')) {
      calls.push([args, where]);
      return result;
    }
    const about = brings[args[2]];
    return about ? { ok: true, output: `Cloning\n${JSON.stringify(about)}` } : { ok: false, output: `no ${args[2]}` };
  };
  const picker = () =>
    createAddonPicker({
      hubDir,
      readConfig: () => config,
      rawBase: 'https://raw.test',
      now: () => clock,
      catalog: createExtCatalog({
        run,
        registry: REGISTRY,
        now: () => clock,
        fetch: async (url) => {
          fetched.push(url);
          if (!web[url]) throw Object.assign(new TypeError('fetch failed'), { cause: new Error('ENOTFOUND') });
          return new Response(JSON.stringify(web[url]));
        },
      }),
      board: async (_dir, method, url, body) => {
        if (method === 'GET') return { addons: rows, project };
        calls.push([method, url, body]);
        return { addon: { id: 'a9', place: 'rail' } };
      },
    });
  const about = (id, more) => ({ kind: 'addon', source: `github:o/r/${id}`, target: `github:o/r/${id}`, sha: SHA, manifest: manifest(id, more) });
  const add = (p, more) => p.add({ dir: DIR, ref: 'ext:review', scope: 'session', session: S1, ...more });
  const refused = async (promise, status) => {
    const err = await promise.then(() => assert.fail('not refused'), (e) => e);
    assert.equal(err.status, status, err.message);
    return err.body;
  };

  beforeEach(() => {
    hubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-picker-'));
    config = { addons: [] };
    rows = [];
    project = undefined;
    calls = [];
    fetched = [];
    clock = 1000;
    result = { ok: true, output: '' };
    brings = { review: about('review', { place: 'pane' }), daily: about('daily', withRoot) };
    web = {
      [REGISTRY]: { extensions: [listed('review', { place: 'pane' }), listed('daily'), { ...listed('app'), kind: 'app' }] },
      [raw('review')]: manifest('review', { place: 'pane' }),
      [raw('daily')]: manifest('daily', withRoot),
    };
  });
  afterEach(() => fs.rmSync(hubDir, { recursive: true, force: true }));

  describe('list', () => {
    it('answers without the registry, then with it, and asks again only after 10 minutes', async () => {
      installed('review');
      const p = picker();
      const first = await p.list({ dir: DIR, session: S1 });
      assert.deepEqual([first.registry, first.addons.map((a) => [a.ref, a.group])], ['pending', [['ext:review', 'installed']]]);
      const [full] = await Promise.all([p.list({ dir: DIR, session: S1, wait: true }), p.list({ dir: DIR, wait: true })]);
      assert.deepEqual(full.addons.map((a) => [a.ref, a.group]), [['ext:review', 'registry'], ['ext:daily', 'registry']]);
      clock += 9 * 60_000;
      assert.equal((await p.list({ dir: DIR })).registry, 'ready');
      assert.equal(fetched.length, 1);
      clock += 2 * 60_000;
      delete web[REGISTRY];
      const old = await p.list({ dir: DIR });
      assert.deepEqual([old.registry, old.addons.length], ['pending', 2], 'the old list shows while it is asked again');
      assert.deepEqual([(await p.list({ dir: DIR, wait: true })).registry, fetched.length > 1], ['failed', true]);
    });

    it('gives the SVG icon of the folder, the registry or the board, and never a path as the short icon', async () => {
      const draw = (x) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M${x} 1h2"/></svg>`;
      installed('review', { manifest: { icon: 'icon.svg' } });
      fs.writeFileSync(path.join(hubDir, 'review', 'icon.svg'), draw(1));
      installed('gone', { manifest: { icon: 'icon.svg' } });
      web[REGISTRY].extensions = [listed('review', { iconSvg: draw(9) }), listed('daily', { iconSvg: draw(2) }), listed('path', { icon: 'icon.svg' }), listed('bad', { iconSvg: '<p/>' })];
      rows = [boardRow('a3', 'own', { iconSvg: draw(3) }), boardRow('a4', 'short', { icon: 'S' })];
      const { addons } = await picker().list({ dir: DIR, wait: true });
      assert.deepEqual(Object.fromEntries(addons.map((a) => [a.name, a.iconSvg ?? a.icon])), { review: draw(1), daily: draw(2), path: null, bad: null, gone: null, own: draw(3), short: 'S' });
    });

    it('keeps the installed add-ons when the registry does not answer', async () => {
      installed('review');
      delete web[REGISTRY];
      const r = await picker().list({ dir: DIR, session: S1, wait: true });
      assert.deepEqual([r.registry, r.registryError, r.addons.length], ['failed', 'Cannot read the registry: ENOTFOUND', 1]);
    });

    it('does not ask a failed registry again for 30 seconds', async () => {
      const saved = web[REGISTRY];
      delete web[REGISTRY];
      const p = picker();
      await p.list({ dir: DIR, wait: true });
      web[REGISTRY] = saved;
      assert.equal((await p.list({ dir: DIR, wait: true })).registry, 'failed');
      clock += 31_000;
      assert.equal((await p.list({ dir: DIR, wait: true })).registry, 'ready');
    });

    it('takes the description of an add-on that no extension installed from the board', async () => {
      rows = [boardRow('a1', 'mine', { here: 'a1', sessions: 1, tagline: 'Read the notes' }), boardRow('a2', 'other', { sessions: 1 })];
      const { addons } = await picker().list({ dir: DIR, session: S1, wait: true });
      assert.deepEqual(addons.filter((a) => a.group === 'sessions').map((a) => a.tagline), ['Read the notes', null]);
    });

    it('gives the state for the session and what it can do next', async () => {
      installed('review', { entry: { scope: 'session' } });
      installed('daily');
      rows = [boardRow('a1', 'review', { here: 'a1', sessions: 2 }), boardRow('a2', 'mine', { sessions: 1 }), boardRow('a3', 'daily', { global: 'a3' })];
      const state = (r) => r.addons.map((a) => [a.ref, a.group, a.state, a.open, a.canSession]);
      const p = picker();
      assert.deepEqual(state(await p.list({ dir: DIR, session: S1, wait: true })), [
        ['ext:review', 'registry', 'session', 'a1', false],
        ['ext:daily', 'registry', 'global', 'a3', false],
        ['board:a2', 'sessions', 'none', null, true],
      ]);
      rows = [];
      assert.deepEqual(state(await p.list({ dir: DIR, session: S1 })).map((r) => r[4]), [true, false], 'one for every session cannot go to a single one');
      assert.deepEqual(state(await p.list({ dir: DIR })).map((r) => r[4]), [false, false], 'no session is open');
      await refused(p.list({ dir: DIR, session: 'x&y' }), 400);
    });
  });

  it('knows an add-on that is on the board by its URL only, and adds no second one', async () => {
    rows = [boardRow('a8', null, { title: 'Mine', url: 'http://localhost:1/?s={sessionId}', global: 'a8' }), boardRow('a7', null, { url: 'http://localhost:9/', sessions: 1 })];
    const p = picker();
    const seen = async (wait) => {
      const r = await p.list({ dir: DIR, session: S1, wait });
      return [r.registry, r.addons.map((a) => [a.ref, a.state, a.open])];
    };
    const all = [['ext:review', 'global', 'a8'], ['ext:daily', 'none', null], ['board:a7', 'none', null]];
    assert.deepEqual(await seen(true), ['ready', all]);
    assert.deepEqual(await seen(false), ['ready', all]);
    assert.equal(fetched.length, 3, 'each manifest is read once');
    assert.match((await refused(add(p, { confirm: ['first'] }), 409)).error, /already in every session/);
    assert.deepEqual(calls, []);
  });

  it('does not ask again for a manifest it could not read, until a minute later', async () => {
    delete web[raw('daily')];
    rows = [boardRow('a7', null, { url: 'http://localhost:9/', sessions: 1 })];
    const p = picker();
    await p.list({ dir: DIR, wait: true });
    const first = fetched.length;
    assert.equal((await p.list({ dir: DIR })).registry, 'ready');
    await p.list({ dir: DIR, wait: true });
    assert.equal(fetched.length, first);
    clock += 61_000;
    await p.list({ dir: DIR, wait: true });
    assert.equal(fetched.length, first + 1);
  });

  describe('add', () => {
    it('refuses a first install without the confirm, with the source and what runs', async () => {
      const p = picker();
      const body = await refused(add(p), 409);
      assert.deepEqual([body.code, body.ask, body.run, body.source, body.place], ['confirm', ['first'], 'node server.js', 'github:o/r/review', 'pane']);
      await refused(add(p, { confirm: true }), 409);
      await refused(add(p, { confirm: ['move'], shown: body.shown }), 409);
      await refused(add(p, { confirm: ['first'] }), 409);
      assert.deepEqual(calls, []);
      rows = [];
      await add(p, { confirm: ['first'], shown: body.shown });
      assert.deepEqual(calls, [[['ext', 'install', 'github:o/r/review', '--at', SHA, '--yes', '--scope', 'session', '--session', S1], { dir: DIR, scope: 'session' }]]);
    });

    it('names the plugin of an add-on that brings skills', async () => {
      const plugin = { marketplace: 'plugin', name: 'review-skill' };
      const brought = { id: 'review-skill@m', runs: ['hooks'] };
      brings.review = { ...about('review', { plugin }), plugin: brought };
      web[REGISTRY].extensions = [listed('review', { plugin: 'review-skill' }), listed('daily')];
      const p = picker();
      const skills = async () => (await p.list({ dir: DIR, session: S1, wait: true })).addons.map((a) => a.skills);
      assert.deepEqual((await refused(add(p), 409)).plugin, brought);
      assert.equal((await refused(add(p, { ref: 'ext:daily' }), 409)).plugin, null);
      assert.deepEqual(await skills(), [true, false]);
      installed('review');
      assert.deepEqual(await skills(), [false, false], 'the installed copy says what it brings, not the registry');
    });

    it('asks about the plugin of an installed add-on in a config dir that does not have it', async () => {
      const dir = path.join(hubDir, 'cfg');
      installed('review', { entry: { scope: 'session' }, manifest: { plugin: { marketplace: '.', name: 'p' } } });
      const write = (file, value) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(value));
      };
      write(path.join(hubDir, 'review', '.claude-plugin', 'marketplace.json'), { name: 'm', plugins: [{ name: 'p', source: './p' }] });
      const body = await refused(add(picker(), { dir }), 409);
      assert.deepEqual([body.ask, body.plugin, body.run], [['plugin'], { id: 'p@m', runs: [] }, undefined]);
      await add(picker(), { dir, confirm: ['plugin'] });
      assert.equal(calls.length, 1);
      write(path.join(dir, 'plugins', 'installed_plugins.json'), { plugins: { 'p@m': [{ scope: 'user', version: '1.0.0' }] } });
      await add(picker(), { dir });
      assert.equal(calls.length, 2, 'the dir has the plugin, so it does not ask');
    });

    it('needs no confirm in a later session, and opens what the board then has', async () => {
      installed('review', { entry: { scope: 'session' } });
      const p = picker();
      result = {
        get ok() {
          rows = [boardRow('a4', 'review', { here: 'a4', sessions: 2 })];
          return true;
        },
      };
      assert.deepEqual(await add(p), { addon: 'a4' });
      assert.deepEqual(fetched, []);
    });

    it('shows again what a first install brings when the confirm is for an older answer', async () => {
      const p = picker();
      const old = await refused(add(p), 409);
      clock += 11 * 60_000;
      brings.review = { ...about('review', { run: 'node new.js' }), sha: 'b'.repeat(40) };
      const body = await refused(add(p, { confirm: ['first'], shown: old.shown }), 409);
      assert.equal(body.run, 'node new.js');
      await add(p, { confirm: ['first'], shown: body.shown });
      assert.deepEqual(calls[0][0].slice(2, 5), ['github:o/r/review', '--at', 'b'.repeat(40)]);
    });

    it('asks for the required settings, from the manifest, the registry or the board', async () => {
      assert.deepEqual((await refused(add(picker(), { ref: 'ext:daily' }), 409)).needs, [ROOT]);
      const missing = { ...ROOT, label: 'Logs', missing: ['session'] };
      web[REGISTRY].extensions = [listed('daily', { settings: withRoot.settings }), listed('review', { settings: ['root'] })];
      rows = [boardRow('a7', null, { needs: [missing], sessions: 1 })];
      const { addons } = await picker().list({ dir: DIR, wait: true });
      assert.deepEqual(addons.map((a) => a.needs), [[ROOT], [], [missing]]);
    });

    it('asks only for a setting that has no value where the add-on goes', async () => {
      const at = (more) => [boardRow('a7', null, { needs: [{ ...ROOT, ...more }], sessions: 1 })];
      const copy = async (scope) => {
        await add(picker(), { ref: 'board:a7', scope, confirm: ['move'] });
        return calls.pop()[2].set;
      };
      rows = at({ missing: ['session'] });
      assert.deepEqual(await copy('global'), {});
      assert.deepEqual((await refused(add(picker(), { ref: 'board:a7' }), 409)).ask, ['values']);
      rows = at({ missing: ['session'], scopes: ['global'] });
      assert.deepEqual(await copy('session'), {});
    });

    it('asks for each value, and passes it as one argument', async () => {
      const p = picker();
      const daily = (more) => add(p, { ref: 'ext:daily', scope: 'global', ...more });
      const { ask, shown } = await refused(daily(), 409);
      assert.deepEqual(ask, ['first', 'values']);
      const wrong = (root) => refused(daily({ confirm: ['first', 'values'], shown, set: { root } }), 409);
      assert.equal((await wrong(' ')).problem, undefined);
      assert.equal((await wrong('notes')).problem, 'Notes must be the full path of a folder');
      await daily({ confirm: ['first', 'values'], shown, set: { root: FOLDER, other: 'x' } });
      assert.deepEqual(calls[0][0], ['ext', 'install', 'github:o/r/daily', '--at', SHA, '--yes', '--dir', DIR, `--set=root=${FOLDER}`]);
    });

    it('moves an add-on of single sessions to every session after its own confirm', async () => {
      installed('review', { entry: { scope: 'session' } });
      rows = [boardRow('a1', 'review', { here: 'a1', sessions: 2 })];
      const p = picker();
      const body = await refused(add(p, { scope: 'global' }), 409);
      assert.deepEqual([body.ask, body.sessions, body.run], [['move'], 2, undefined]);
      await add(p, { scope: 'global', confirm: ['move'] });
      assert.deepEqual(calls[0][0], ['ext', 'install', 'review', '--yes', '--dir', DIR, '--from-sessions']);
    });

    it('copies an add-on that no extension installed through the board', async () => {
      rows = [boardRow('a2', 'mine', { sessions: 1 })];
      const p = picker();
      assert.equal((await add(p, { ref: 'board:a2' })).addon, 'a9');
      await add(p, { ref: 'board:a2', scope: 'global', confirm: ['move'] });
      assert.deepEqual(calls, [
        ['POST', '/api/hub/addons/a2/copy', { scope: S1, set: {}, fromSessions: false }],
        ['POST', '/api/hub/addons/a2/copy', { scope: 'global', set: {}, fromSessions: true }],
      ]);
    });

    it('takes only an add-on of the list, never a path or a URL', async () => {
      const p = picker();
      for (const ref of ['C:/x', 'github:o/r', 'ext:../x', 'ext:--yes=', undefined]) await refused(add(p, { ref }), 400);
      await refused(add(p, { ref: 'ext:app' }), 404);
      await refused(add(p, { ref: 'board:a7' }), 404);
      await refused(add(p, { session: null }), 400);
      await refused(add(p, { session: '--global' }), 400);
      await refused(add(p, { scope: 'user' }), 400);
      assert.deepEqual(calls, []);
    });

    it('refuses what is there already, and a single session for one of every session', async () => {
      installed('review');
      const p = picker();
      assert.match((await refused(add(p), 409)).error, /installed for every session/);
      rows = [boardRow('a1', 'review', { global: 'a1' })];
      assert.match((await refused(add(p, { scope: 'global' }), 409)).error, /already in every session/);
      rows = [boardRow('a1', 'review', { here: 'a1' })];
      assert.match((await refused(add(p), 409)).error, /already in this session/);
    });

    it("passes on the installer's error, and one of the network", async () => {
      result = { ok: false, output: 'it needs hub 99' };
      const p = picker();
      const { shown } = await refused(add(p), 409);
      assert.equal((await refused(add(p, { confirm: ['first'], shown }), 500)).error, 'it needs hub 99');
      delete brings.daily;
      assert.equal((await refused(add(p, { ref: 'ext:daily' }), 500)).error, 'no daily');
      delete web[REGISTRY];
      assert.match((await refused(add(picker()), 502)).error, /Cannot read the registry: ENOTFOUND/);
    });
  });

  it("removes the session's own entry at once, and one of every session after a confirm", async () => {
    rows = [boardRow('a1', 'review', { here: 'a1', sessions: 1 }), boardRow('a2', 'daily', { global: 'a2' })];
    const p = picker();
    await refused(p.remove({ dir: DIR, session: null, id: 'a1' }), 409);
    await refused(p.remove({ dir: DIR, session: S1, id: '../a1' }), 400);
    assert.deepEqual((({ code, stays }) => [code, stays])(await refused(p.remove({ dir: DIR, session: S1, id: 'a2' }), 409)), ['confirm', false]);
    installed('daily');
    assert.equal((await refused(p.remove({ dir: DIR, session: S1, id: 'a2' }), 409)).stays, true);
    assert.deepEqual(calls, []);
    assert.deepEqual(await p.remove({ dir: DIR, session: S1, id: 'a1' }), {});
    assert.deepEqual(await p.remove({ dir: DIR, session: S1, id: 'a2', confirm: true }), {});
    assert.deepEqual(calls, [
      ['DELETE', `/api/addons/a1?session=${S1}`, undefined],
      ['DELETE', '/api/addons/a2', undefined],
    ]);
    assert.deepEqual([await p.usage(DIR, 'review'), await p.usage(DIR, 'daily')], [{ every: false, sessions: 1, projects: [] }, { every: true, sessions: 0, projects: [] }]);
  });

  describe('project scope', () => {
    const APP = 'C:/work/app';
    const toProject = (p, more) => add(p, { scope: 'project', project: APP, ...more });

    it('offers the project when the board knows it, and names it', async () => {
      installed('daily');
      rows = [boardRow('a1', 'review', { project: 'a1', projects: [APP] }), boardRow('a2', 'mine', { here: 'a2', sessions: 1 })];
      const p = picker();
      const list = async (session = S1) => p.list({ dir: DIR, session, wait: true });
      assert.equal('project' in (await list()), false, 'a Kanban from before the scope');
      project = null;
      const unknown = await list();
      assert.deepEqual([unknown.project, unknown.addons.some((a) => a.canProject)], [null, false]);
      project = APP;
      const known = await list();
      assert.deepEqual(known.project, { path: APP, name: 'app' });
      assert.deepEqual(known.addons.map((a) => [a.ref, a.state, a.open, a.canSession, a.canProject]), [
        ['ext:review', 'project', 'a1', false, false],
        ['ext:daily', 'none', null, false, false],
        ['board:a2', 'session', 'a2', false, true],
      ]);
      assert.equal('project' in (await list(null)), false);
    });

    it('names the entry of the state when the session has its own one beside it', async () => {
      project = APP;
      rows = [boardRow('a2', 'mine', { here: 'a2', project: 'a1', projects: [APP], sessions: 1 })];
      const [row] = (await picker().list({ dir: DIR, session: S1, wait: true })).addons.filter((a) => a.ref === 'board:a2');
      assert.deepEqual([row.state, row.open, row.shared], ['project', 'a2', 'a1']);
    });

    it('installs for the folder the user saw, and moves only the sessions of the project', async () => {
      installed('review', { entry: { scope: 'session' } });
      project = APP;
      rows = [boardRow('a1', 'review', { here: 'a1', sessions: 3, projectSessions: 2 })];
      const p = picker();
      const body = await refused(toProject(p), 409);
      assert.deepEqual([body.ask, body.sessions], [['move'], 2]);
      await toProject(p, { confirm: ['move'] });
      assert.deepEqual(calls[0], [['ext', 'install', 'review', '--yes', '--scope', 'project', '--session', S1, '--from-sessions'], { dir: DIR, scope: 'project' }]);
      assert.match((await refused(toProject(p, { project: 'C:/other' }), 409)).error, /is C:\/work\/app now/);
      project = null;
      await refused(toProject(p), 409);
      project = undefined;
      await refused(toProject(p), 501);
      assert.equal(calls.length, 1);
    });

    it('copies through the board, and names the projects that a move to every session takes it off', async () => {
      project = APP;
      rows = [boardRow('a2', 'mine', { sessions: 1, projectSessions: 0 })];
      const p = picker();
      await toProject(p, { ref: 'board:a2' });
      assert.deepEqual(calls, [['POST', '/api/hub/addons/a2/copy', { scope: { project: APP }, set: {}, fromSessions: false }]]);
      rows = [boardRow('a2', 'mine', { project: 'a2', projects: [APP] })];
      assert.match((await refused(add(p, { ref: 'board:a2' }), 409)).error, /every session of the project C:\/work\/app/);
      const body = await refused(add(p, { ref: 'board:a2', scope: 'global' }), 409);
      assert.deepEqual([body.ask, body.projects], [['move'], [APP]]);
    });

    it('takes it off the whole project after a confirm that names the project', async () => {
      project = APP;
      rows = [boardRow('a1', 'review', { project: 'a1', projects: [APP] })];
      const p = picker();
      const { code, project: named, stays } = await refused(p.remove({ dir: DIR, session: S1, id: 'a1' }), 409);
      assert.deepEqual([code, named, stays], ['confirm', APP, false]);
      await p.remove({ dir: DIR, session: S1, id: 'a1', confirm: true });
      assert.deepEqual(calls, [['DELETE', `/api/addons/a1?session=${S1}`, undefined]]);
      assert.deepEqual(await p.usage(DIR, 'review'), { every: false, sessions: 0, projects: [APP] });
    });
  });
});
