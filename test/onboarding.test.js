const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { source } = require('./helpers/hub-keys');
const { findConfigDirs, pluginsToInstall, setupStatus } = require('../lib/onboarding');

describe('onboarding', () => {
  let home;
  const write = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  };
  const real = (p) => fs.realpathSync.native(p);
  const plugin = { id: 'x@y', name: 'X', bundled: '1.0.0', install: 'x --install', args: ['--install'] };
  const install = (dir, version, enabled = true) => {
    write(path.join(dir, 'plugins', 'installed_plugins.json'), { plugins: { 'x@y': [{ scope: 'user', version }] } });
    write(path.join(dir, 'settings.json'), { enabledPlugins: { 'x@y': enabled } });
  };

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-onboarding-'));
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('finds .claude* dirs with settings or projects that the hub does not list', () => {
    write(path.join(home, '.claude', 'settings.json'), {});
    write(path.join(home, '.claude-work', 'projects', 'a', 'x.jsonl'), {});
    write(path.join(home, '.claude-cache', 'blob'), {});
    write(path.join(home, '.claude-hub', 'settings.json'), {});
    write(path.join(home, 'other', 'settings.json'), {});
    const found = findConfigDirs({ home, known: [path.join(home, '.claude')], hubDir: path.join(home, '.claude-hub') });
    assert.deepEqual(found, [real(path.join(home, '.claude-work'))]);
  });

  it('finds nothing when the home folder cannot be read', () => {
    assert.deepEqual(findConfigDirs({ home: path.join(home, 'none'), known: [], hubDir: home }), []);
  });

  it('installs only plugins that are missing or old, never a turned-off one', () => {
    const a = path.join(home, 'a');
    assert.deepEqual(pluginsToInstall(a, [plugin]), [plugin]);
    install(a, '0.9.0');
    assert.deepEqual(pluginsToInstall(a, [plugin]), [plugin]);
    install(a, '0.9.0', false);
    assert.deepEqual(pluginsToInstall(a, [plugin]), []);
    install(a, '1.0.0');
    assert.deepEqual(pluginsToInstall(a, [plugin]), []);
  });

  it('asks for no missing optional plugin, but offers it, and updates one that is old', () => {
    const a = path.join(home, 'a');
    const optional = { ...plugin, optional: true };
    const status = () => {
      const s = setupStatus({ autostart: false, configDirs: [a], activeConfigDir: a, candidates: [], plugins: [optional] });
      return [s.pluginsDone, s.dirs[0].pending, s.dirs[0].offered, s.dirs[0].plugins[0].optional];
    };
    assert.deepEqual(status(), [true, false, true, true]);
    assert.deepEqual(pluginsToInstall(a, [optional]), []);
    assert.deepEqual(pluginsToInstall(a, [optional], { optional: true }), [optional]);
    install(a, '0.9.0');
    assert.deepEqual(status(), [false, true, true, true]);
    assert.deepEqual(pluginsToInstall(a, [optional]), [optional]);
    install(a, '1.0.0', false);
    assert.deepEqual(status(), [true, false, false, true]);
  });

  it('is finished with start at log on left off, and shows the choice only where it works', () => {
    const ctx = { setupModal: { mode: 'setup' }, isInstalledApp: () => true };
    vm.runInNewContext(`${source('setupSteps')}\n${source('neededSteps')}\nthis.steps = setupSteps; this.needed = neededSteps;`, ctx);
    const steps = (supported, state) => {
      ctx.autostart = state;
      return ctx.steps({ autostart: supported, candidates: [], pluginsDone: true });
    };
    assert.equal(ctx.needed(steps(true, null)).every((st) => st.done), true, 'before the state is read');
    const off = steps(true, { autostart: false });
    assert.equal(off.find((st) => st.id === 'autostart').done, false);
    assert.equal(ctx.needed(off).every((st) => st.done), true);
    assert.equal(steps(true, { autostart: true }).find((st) => st.id === 'autostart').done, true);
    assert.equal(steps(false, null).some((st) => st.id === 'autostart'), false);
  });

  it('ends with the optional extensions, which never count, and leaves them out of the update window', () => {
    const ctx = { setupModal: { mode: 'setup' }, isInstalledApp: () => true };
    vm.runInNewContext(`${source('setupSteps')}\n${source('neededSteps')}\nthis.steps = setupSteps; this.needed = neededSteps;`, ctx);
    const steps = () => ctx.steps({ autostart: false, candidates: [], pluginsDone: true });
    assert.equal(steps().at(-1).id, 'extensions');
    assert.equal(ctx.needed(steps()).every((st) => st.done), true);
    ctx.setupModal.mode = 'update';
    assert.equal(steps().some((st) => st.id === 'extensions'), false);
  });

  it('reads the extensions only on Browse', async () => {
    let reads = 0;
    const ctx = {
      setupModal: { open: true, browsing: false },
      loadAddonList: async () => reads++,
      renderSetup() {},
      document: { querySelector: () => ({ scrollIntoView() {} }) },
    };
    vm.runInNewContext(`${source('toggleSetupExtensions')}\nthis.toggle = toggleSetupExtensions;`, ctx);
    assert.equal(reads, 0);
    await ctx.toggle();
    assert.deepEqual([ctx.setupModal.browsing, reads], [true, 1]);
    await ctx.toggle();
    assert.deepEqual([ctx.setupModal.browsing, reads], [false, 1]);
  });

  it('asks before it adds an extension to every session, and Cancel, Escape and the end go back to the checklist', async () => {
    const posts = [];
    let answer = { data: { code: 'confirm', ask: ['first'], shown: 'x1', error: 'needs a confirm' } };
    let returns = 0;
    const palette = { addons: {} };
    const ctx = {
      palette,
      setupModal: { open: true },
      sendJson: async (method, url, body) => {
        posts.push([method, url, { ...body }]);
        throw Object.assign(new Error('no git'), answer);
      },
      showPalette() {},
      closePalette: () => Object.assign(palette, { back: null, addonStep: null }),
      renderAddonStep() {},
      backToSetup: () => returns++,
    };
    const names = ['showAddStep', 'askSetupExtension', 'dismissPalette', 'closeAddonStep', 'escapePalette', 'plusDone'];
    vm.runInNewContext(`${names.map(source).join('\n')}\nthis.f = { ${names} };`, ctx);
    const row = { ref: 'ext:git-changes', name: 'Git Changes', canSession: true, canProject: true };
    for (const leave of [ctx.f.closeAddonStep, ctx.f.escapePalette, ctx.f.plusDone]) {
      await ctx.f.askSetupExtension(row, 'k');
      const { scope, shown, error, row: asked } = palette.addonStep;
      assert.deepEqual([scope, shown, error, asked.canSession, asked.canProject], ['global', 'x1', null, false, false]);
      leave();
    }
    assert.equal(returns, 3);
    assert.deepEqual(posts[0], ['POST', '/api/addons', { ref: 'ext:git-changes', scope: 'global' }]);
    answer = {};
    await assert.rejects(ctx.f.askSetupExtension(row, 'k'), /Could not add Git Changes: no git/);
    assert.equal(palette.addonStep, null);
  });

  it('reports plugins done only when every dir is settled', () => {
    const a = path.join(home, 'a');
    const b = path.join(home, 'b');
    install(a, '1.0.0');
    const base = { autostart: false, configDirs: [a, b], activeConfigDir: a, candidates: [], plugins: [plugin] };
    const s = setupStatus(base);
    assert.equal(s.pluginsDone, false);
    assert.deepEqual(
      s.dirs.map((d) => [d.active, d.plugins[0].state, d.pending]),
      [
        [true, 'ok', false],
        [false, 'missing', true],
      ],
    );
    install(b, '1.0.0', false);
    assert.equal(setupStatus(base).pluginsDone, true);
  });
});
