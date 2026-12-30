const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { APPS, HUB_ROOT, appRoot } = require('../lib/apps');
const { BUNDLED, readMod, resolveMods, modAssets, modSettings, appModEnv, hubModScript } = require('../lib/mods');
const { coreVars } = require('../lib/themes');

describe('resolveMods', () => {
  let bundled;
  let logs;
  const write = (f, s) => fs.writeFileSync(path.join(bundled, 'probe', f), s);
  const resolve = (surfaces) => resolveMods({ mods: [{ id: 'probe', source: 'bundled' }] }, os.tmpdir(), { warn: (l) => logs.push(l), surfaces, bundled });

  beforeEach(() => {
    logs = [];
    bundled = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-mods-'));
    fs.mkdirSync(path.join(bundled, 'probe'));
    write('hub.css', 'body{}');
    write('hub.js', '1');
    write('kanban.css', 'a{}');
    const targets = { hub: { surface: 1, css: ['hub.css'], js: ['hub.js'] }, kanban: { surface: 2, css: ['kanban.css'] }, cost: { surface: 1, css: ['kanban.css'] } };
    write('mod.json', JSON.stringify({ manifest: 1, kind: 'mod', id: 'probe', targets }));
  });
  afterEach(() => fs.rmSync(bundled, { recursive: true, force: true }));

  it('keeps a target whose surface matches, and skips the others with a reason', () => {
    const [m] = resolve({ hub: 1, kanban: 1, cost: null });
    assert.deepEqual(Object.keys(m.targets), ['hub']);
    assert.deepEqual(logs, [
      '[mods] probe: skipped its kanban files: they are written for surface 2, and kanban has surface 1',
      '[mods] probe: skipped its cost files: they are written for surface 1, and cost has no mod surface',
    ]);
  });

  it('skips a target whose app is not enabled without a log line', () => {
    const [m] = resolve({ hub: 1 });
    assert.deepEqual(Object.keys(m.targets), ['hub']);
    assert.deepEqual(logs, []);
  });

  it('loads the mod of an enabled app, unless mods are off', () => {
    const apps = [{ id: 'cost' }, { id: 'probe', modRoot: path.join(bundled, 'probe') }];
    const ids = (off) => resolveMods({}, os.tmpdir(), { warn: (l) => logs.push(l), surfaces: { hub: 1 }, apps, off }).map((m) => m.id);
    assert.deepEqual(ids(false), ['probe']);
    assert.deepEqual(logs, []);
    assert.deepEqual(ids(true), []);
    assert.match(logs.join(), /mods are off/);
  });

  it('loads no mod when mods are off', () => {
    const mods = resolveMods({ mods: [{ id: 'probe', source: 'bundled' }] }, os.tmpdir(), { warn: (l) => logs.push(l), surfaces: { hub: 1 }, bundled, off: true });
    assert.deepEqual(mods, []);
    assert.equal(hubModScript(modAssets(mods, 'hub')), '');
  });

  it('serves the hub page the mod runtime and its scripts, and nothing for CSS alone', () => {
    const mods = resolve({ hub: 1 });
    const script = hubModScript(modAssets(mods, 'hub'));
    assert.match(script, /^self\.ClaudeHubMods = \{"mods":\[\{"id":"probe","version":"\w+"\}\],"js":\["\/mods\/probe\/hub\.js\?v=\w+"\]\};\n/);
    assert.match(script, /var ClaudeHubModKit/);
    assert.match(script, /self\.hubMods = ClaudeHubModKit\.createMods\(self\);\nself\.ClaudeHub = \{ mod: hubMods\.mod \};\n$/);
    const cssOnly = [{ ...mods[0], targets: { hub: { css: ['hub.css'], js: [] } } }];
    assert.equal(hubModScript(modAssets(cssOnly, 'hub')), '');
    const values = { probe: { snow: false }, other: { x: true } };
    assert.match(hubModScript(modAssets(cssOnly, 'hub'), modSettings(cssOnly, 'hub', values)), /"js":\[\],"settings":\{"probe":\{"snow":false\}\}\};\n/);
  });

  it('reads the settings of a mod and gives a page the values of its own mods', () => {
    const file = path.join(bundled, 'probe', 'mod.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    const snow = { key: 'snow', type: 'boolean', label: 'Snow', default: true };
    write('mod.json', JSON.stringify({ ...manifest, settings: [snow] }));
    const mods = resolve({ hub: 1, kanban: 2 });
    assert.deepEqual(mods[0].settings, [snow]);
    const values = { probe: { snow: false }, other: { x: true } };
    assert.deepEqual(modSettings(mods, 'hub', values), { probe: { snow: false } });
    assert.deepEqual(JSON.parse(appModEnv(mods, 'kanban', values)).assets.settings, { probe: { snow: false } });
    assert.equal(modSettings(mods, 'hub', {}), undefined);

    const apps = [{ id: 'probe', modRoot: path.join(bundled, 'probe') }];
    const [ofApp] = resolveMods({}, os.tmpdir(), { warn: (l) => logs.push(l), surfaces: { hub: 1 }, apps });
    assert.deepEqual(ofApp.settings, []);
    assert.match(logs.join(), /ignored its settings/);

    write('mod.json', JSON.stringify({ ...manifest, settings: [{ ...snow, default: 'yes' }] }));
    assert.throws(() => readMod(path.join(bundled, 'probe')), /settings "snow": default must be a boolean/);
  });
});

// server.js strips these exact tags from the page when no mod is on; a reworded tag would stay.
it('the hub page holds the mod tags server.js strips', () => {
  const page = fs.readFileSync(path.join(HUB_ROOT, 'public', 'index.html'), 'utf8');
  assert.ok(page.includes('<link rel="stylesheet" href="/mods/hub.css">'));
  assert.ok(page.includes('<script src="/mods/hub.js"></script>'));
});

// A bundled mod, or the mod of an example, may use only the names its targets' surfaces list. A rename on either side fails here.
describe('the mods of this repo keep to the mod surface', () => {
  const surfaceOf = (target) => {
    const app = APPS.find((a) => a.id === target);
    const root = target === 'hub' ? HUB_ROOT : appRoot(app, HUB_ROOT, require.resolve);
    return JSON.parse(fs.readFileSync(path.join(root, 'mod-surface.json'), 'utf8'));
  };
  const themeVars = new Set(Object.keys(coreVars({ sidebar: 1, sidebarItem: 1 }, 'dark')));
  const all = (text, re) => [...text.matchAll(re)].map((m) => m[1]);
  const roots = [BUNDLED, path.join(HUB_ROOT, 'examples')]
    .flatMap((dir) => fs.readdirSync(dir).map((id) => [id, path.join(dir, id)]))
    .filter(([, root]) => fs.existsSync(path.join(root, 'mod.json')));

  it('finds the bundled mods and the Projects example', () => assert.ok(['xmas', 'projects'].every((id) => roots.some(([r]) => r === id))));

  for (const [id, root] of roots) {
    const { manifest } = readMod(root, id);
    for (const [target, parts] of Object.entries(manifest.targets)) {
      it(`${id} for ${target}`, () => {
        const surface = surfaceOf(target);
        assert.equal(parts.surface, surface.surface, 'surface version');
        const states = new Set(Object.values(surface.states ?? {}).flatMap(Object.keys));
        const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
        const css = (parts.css ?? []).map(read).join('\n');
        const js = (parts.js ?? []).map(read).join('\n');
        const own = (name) => name.startsWith(`${id}-`);
        const topic = (name) => name.startsWith(`${id}:`);
        for (const part of all(css + js, /data-hub-part="([^"]+)"/g)) assert.ok(surface.parts[part], `part ${part}`);
        for (const fn of all(js, /mod\.wrap\('([^']+)'/g)) assert.ok(surface.functions[fn], `function ${fn}`);
        const attrs = (manifest.settings ?? []).map((s) => `data-hub-mod-${id}-${s.key}`);
        for (const attr of all(css + js, /(data-hub-(?!part\b|mode\b)[\w-]+)/g)) assert.ok(attrs.includes(attr), `attribute ${attr}`);
        for (const event of all(js, /mod\??\.on\('([^']+)'/g)) assert.ok(event === 'settings.changed' || surface.events[event] || (target === 'hub' && topic(event)), `event ${event}`);
        for (const t of all(js, /mod\.send\('([^']+)'/g)) assert.ok(topic(t), `topic ${t}`);
        const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\([^)]*\)|"[^"]*"/g, '');
        for (const v of all(rules, /var\((--[\w-]+)/g)) assert.ok(own(v.slice(2)) || themeVars.has(v), `var ${v}`);
        for (const selector of all(rules, /([^{};]+)\{/g).filter((s) => !s.trim().startsWith('@') && !/^\s*(from|to|[\d.]+%)(\s*,\s*(from|to|[\d.]+%))*\s*$/.test(s))) {
          for (const cls of all(selector, /\.([a-zA-Z][\w-]*)/g)) assert.ok(own(cls) || states.has(cls), `class .${cls} in "${selector.trim()}"`);
        }
      });
    }
  }
});
