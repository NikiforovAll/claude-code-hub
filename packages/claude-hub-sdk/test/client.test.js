const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createClaudeHub, comboOf } = require('../src/client');
const { keyParts } = require('../src/keys');
const stub = require('../src/stub');

const HUB = 'http://localhost:3540';
const APP = 'http://localhost:3541';
const VARS = { '--accent': '#e86f33', '--bg-deep': '#111' };
const CACHED = { 'claude-hub:vars': JSON.stringify({ origin: HUB, vars: VARS }) };
const NO_MODS = { key: '', code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
const ctrlAlt = (key, code) => ({ ...NO_MODS, key, code, ctrlKey: true, altKey: true });

function fakeEnv({
  framed = true,
  config = { enabled: true, url: HUB },
  readyState = 'complete',
  storage = {},
  platform = 'Win32',
  nested = false,
  ancestors,
} = {}) {
  const listeners = {};
  const on = (type, fn, capture = false) => {
    if (!listeners[type]) listeners[type] = [];
    listeners[type].push({ fn, capture });
  };
  const off = (type, fn, capture = false) => {
    listeners[type] = (listeners[type] || []).filter((l) => l.fn !== fn || l.capture !== capture);
  };
  const fire = (type, e) => {
    let stopped = false;
    e ??= {};
    e.stopImmediatePropagation = () => {
      stopped = true;
    };
    const all = listeners[type] || [];
    for (const { fn } of [...all.filter((l) => l.capture), ...all.filter((l) => !l.capture)]) if (!stopped) fn(e);
  };
  const parent = { sent: [], postMessage: (msg, origin) => parent.sent.push({ msg, origin }) };
  const style = new Map();
  const styleCalls = [];
  const timers = [];
  const opened = [];
  const sheets = [];
  const win = {
    addEventListener: on,
    removeEventListener: off,
    navigator: { platform },
    fetch: async () => ({ json: async () => config }),
    localStorage: {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => {
        storage[k] = String(v);
      },
      removeItem: (k) => {
        delete storage[k];
      },
    },
    setTimeout: (fn) => timers.push(fn),
    clearTimeout: (id) => {
      if (id) timers[id - 1] = null;
    },
    open: (...args) => opened.push(args),
    document: {
      readyState,
      addEventListener: on,
      createElement: (tag) => ({ tag, textContent: '' }),
      head: { appendChild: (el) => sheets.push(el) },
      body: {
        style: {
          setProperty: (k, v) => {
            styleCalls.push(k);
            style.set(k, v);
          },
          removeProperty: (k) => style.delete(k),
        },
      },
    },
  };
  // Nested: the page sits in another app's page, which sits in the hub. Only the hub (top) is recorded.
  const middle = { sent: [], postMessage: (msg, origin) => middle.sent.push({ msg, origin }) };
  win.parent = framed ? (nested ? middle : parent) : win;
  win.top = framed ? parent : win;
  win.location = { origin: APP, ...(ancestors && { ancestorOrigins: ancestors }) };
  return {
    middle,
    win,
    style,
    styleCalls,
    storage,
    opened,
    sheets,
    sent: () => parent.sent.map((s) => s.msg),
    posts: () => parent.sent,
    fromHub: (data, { source = parent, origin = HUB } = {}) => fire('message', { data, source, origin }),
    load: () => fire('load'),
    keyup: (key) => fire('keyup', { key }),
    blur: () => fire('blur'),
    listening: () => Object.values(listeners).flat().length,
    key: (init) => {
      const e = { ...NO_MODS, ...init };
      e.prevented = false;
      e.preventDefault = () => {
        e.prevented = true;
      };
      fire('keydown', e);
      return e;
    },
    click: (href, { type = 'click', button = type === 'click' ? 0 : 1, prevented = false, attrs = {} } = {}) => {
      const all = { href, ...attrs };
      const a = { href, getAttribute: (n) => all[n] ?? null, hasAttribute: (n) => n in all };
      const e = {
        type,
        button,
        defaultPrevented: prevented,
        target: { closest: (sel) => (sel === 'a[href]' ? a : null) },
      };
      e.preventDefault = () => {
        e.defaultPrevented = true;
      };
      fire(type, e);
      return e;
    },
    endWait: () => {
      for (const fn of timers.splice(0)) fn?.();
    },
  };
}

const settle = () => new Promise((r) => setImmediate(r));

async function connected(opts = {}, envOpts = {}) {
  const env = fakeEnv(envOpts);
  const hub = createClaudeHub(env.win).connect(opts);
  await settle();
  return { env, hub };
}

const welcome = (extra = {}) => ({ type: 'hub:welcome', protocol: 1, forward: [], themes: [], actions: [], ...extra });
const themeEvent = (payload) => ({ type: 'hub:event', topic: 'theme.changed', payload });

describe('handshake', () => {
  it('sends hello once, after load and /hub-config, to the hub origin', async () => {
    const env = fakeEnv({ readyState: 'loading' });
    const hub = createClaudeHub(env.win).connect();
    hub.subscribe('project.changed', () => {});
    await settle();
    assert.deepEqual(env.sent(), []);
    env.load();
    await settle();
    assert.deepEqual(env.posts(), [
      { msg: { type: 'hub:hello', protocol: [1], subscribes: ['project.changed'] }, origin: HUB },
    ]);
    assert.equal(hub.status, 'waiting');
  });

  it('goes live on welcome', async () => {
    const { env, hub } = await connected();
    const seen = [];
    hub.onStatus((s) => seen.push(s));
    env.fromHub(welcome());
    assert.equal(hub.status, 'live');
    env.endWait();
    assert.deepEqual(seen, ['live']);
  });

  // The page's answer to "reduce motion", with a system that has no preference.
  const withMotion = (options) => {
    const env = fakeEnv(options);
    env.win.EventTarget = EventTarget;
    env.win.document.removeEventListener = () => {};
    env.win.matchMedia = (media) => Object.assign(new EventTarget(), { media, matches: media === '(min-color: 0)' });
    const { connect } = createClaudeHub(env.win);
    return { env, connect, reduces: () => env.win.matchMedia('(prefers-reduced-motion: reduce)').matches };
  };
  const MOTION = 'claude-hub:animations';

  it('takes the animations choice from welcome and hub:animations, and caches it for the next load', async () => {
    const { env, connect, reduces } = withMotion();
    connect();
    await settle();
    env.fromHub({ ...welcome(), animations: 'off' });
    assert.equal(reduces(), true);
    assert.deepEqual(JSON.parse(env.storage[MOTION]), { origin: HUB, choice: 'off' });
    assert.equal(withMotion({ storage: env.storage }).reduces(), true);
    env.fromHub({ type: 'hub:animations', animations: 'system' });
    assert.equal(reduces(), false);
    assert.equal(env.storage[MOTION], undefined);
  });

  it('follows the system under a hub that sends no animations, and with no hub', async () => {
    const cached = () => ({ [MOTION]: JSON.stringify({ origin: HUB, choice: 'off' }) });
    const old = withMotion({ storage: cached() });
    old.connect();
    await settle();
    assert.equal(old.reduces(), true);
    old.env.fromHub(welcome());
    assert.equal(old.reduces(), false);
    assert.equal(old.env.storage[MOTION], undefined);
    const alone = withMotion({ storage: cached(), config: {} });
    alone.connect();
    await settle();
    assert.equal(alone.reduces(), false);
    assert.equal(withMotion({ storage: cached(), framed: false }).reduces(), false);
    assert.equal(withMotion({ storage: cached(), ancestors: ['http://localhost:9999'] }).reduces(), false);
  });

  it('takes the app settings from welcome and from hub:settings', async () => {
    const { env, hub } = await connected();
    const seen = [];
    hub.onSettings((s) => seen.push(s));
    env.fromHub({ type: 'hub:settings', settings: { zenCentered: true } });
    assert.equal(hub.settings, null);
    env.fromHub(welcome({ settings: { zenCentered: false } }));
    assert.deepEqual(hub.settings, { zenCentered: false });
    env.fromHub({ type: 'hub:settings', settings: { zenCentered: true } });
    assert.deepEqual(seen, [{ zenCentered: false }, { zenCentered: true }]);
    const late = [];
    hub.onSettings((s) => late.push(s));
    assert.deepEqual(late, [{ zenCentered: true }]);
  });

  it('takes new keys from hub:keys after welcome', async () => {
    const { env, hub } = await connected();
    let calls = 0;
    hub.onKeys(() => calls++);
    env.fromHub({ type: 'hub:keys', forward: ['ctrl+.'], keys: { 'hub.settings': 'ctrl+.' } });
    assert.deepEqual(hub.forwardCombos(), []);
    env.fromHub(welcome());
    env.fromHub({ type: 'hub:keys', forward: ['ctrl+.'], keys: { 'hub.settings': 'ctrl+.' } });
    assert.deepEqual(hub.forwardCombos(), ['ctrl+.']);
    assert.equal(hub.keyLabel('hub.settings').join('+'), 'Ctrl+.');
    assert.equal(calls, 1);
  });

  it('gives empty settings for a welcome with none', async () => {
    const { env, hub } = await connected();
    env.fromHub(welcome());
    assert.deepEqual(hub.settings, {});
  });

  it('ignores a welcome with another protocol', async () => {
    const { env, hub } = await connected();
    env.fromHub(welcome({ protocol: 2 }));
    assert.equal(hub.status, 'waiting');
  });

  it('drops messages from a wrong source or origin', async () => {
    const { env, hub } = await connected();
    const seen = [];
    hub.onActive((a) => seen.push(a));
    env.fromHub({ type: 'hub:active', active: true }, { source: {} });
    env.fromHub({ type: 'hub:active', active: true }, { origin: 'http://localhost:9999' });
    assert.deepEqual(seen, []);
    env.fromHub({ type: 'hub:active', active: true });
    assert.deepEqual(seen, [true]);
  });

  it('sends hello again from a new document', async () => {
    const first = await connected();
    const second = await connected();
    assert.equal(first.env.sent()[0].type, 'hub:hello');
    assert.equal(second.env.sent()[0].type, 'hub:hello');
  });

  it('returns the same hub on a second connect', () => {
    const client = createClaudeHub(fakeEnv().win);
    assert.equal(client.connect(), client.connect());
  });
});

describe('no welcome', () => {
  it('stops waiting 2 s after hello and calls no hub', async () => {
    const standalone = { 'session.cost': () => 'http://localhost:3543/' };
    const { env, hub } = await connected({ standalone });
    const result = hub.invoke('session.cost', { session: 's1' });
    await settle();
    env.endWait();
    assert.equal(hub.status, 'unanswered');
    assert.deepEqual(await result, { ok: false, reason: 'unhandled' });
    assert.equal(hub.can('session.cost'), false);
    assert.deepEqual(env.sent().slice(1), []);
    assert.deepEqual(env.opened, []);
  });

  it('forwards no key before welcome', async () => {
    const { env, hub } = await connected();
    assert.equal(env.key(ctrlAlt('p', 'KeyP')).prevented, false);
    assert.equal(hub.forwards(ctrlAlt('p', 'KeyP')), false);
  });

  it('ignores the v0 messages hub:keys, hub:project and hub:theme', async () => {
    const env = fakeEnv();
    const hub = createClaudeHub(env.win).connect();
    const got = [];
    hub.subscribe('project.changed', (p) => got.push(p));
    hub.subscribe('theme.changed', (p) => got.push(p));
    await settle();
    const v0 = () => {
      env.fromHub({ type: 'hub:keys', keys: ['ctrl+alt+p'] });
      env.fromHub({ type: 'hub:project', project: 'C:/p', encoded: 'C--p', name: 'p' });
      env.fromHub({ type: 'hub:theme', theme: 'light', colorTheme: 'ember', vars: VARS });
    };
    v0();
    env.fromHub(welcome({ forward: ['alt+1'] }));
    v0();
    assert.equal(env.key(ctrlAlt('p', 'KeyP')).prevented, false);
    assert.equal(env.style.size, 0);
    assert.deepEqual(got, []);
    const payload = { project: 'C:/q', encoded: 'C--q', name: 'q' };
    env.fromHub({ type: 'hub:event', topic: 'project.changed', payload });
    assert.deepEqual(got, [payload]);
  });
});

describe('theme', () => {
  const binding = () => {
    const state = { theme: 'dark', colorTheme: 'ember' };
    const sets = [];
    return {
      state,
      sets,
      get: () => ({ ...state }),
      set: (t) => {
        sets.push(t);
        Object.assign(state, t);
      },
    };
  };

  it('puts vars on body, caches them and applies only a change', async () => {
    const { env } = await connected();
    env.fromHub(themeEvent({ theme: 'dark', colorTheme: 'ember', vars: VARS }));
    env.fromHub(themeEvent({ theme: 'dark', colorTheme: 'ember', vars: { ...VARS } }));
    assert.equal(env.style.get('--accent'), '#e86f33');
    assert.equal(env.styleCalls.length, 2);
    assert.deepEqual(JSON.parse(env.storage['claude-hub:vars']), { origin: HUB, vars: VARS });
    env.fromHub(themeEvent({ theme: 'dark', colorTheme: 'ember', vars: { '--accent': '#000' } }));
    assert.deepEqual([...env.style.keys()], ['--accent']);
  });

  it('paints the cached set when the script runs, framed only', () => {
    const framed = fakeEnv({ storage: { ...CACHED } });
    createClaudeHub(framed.win);
    assert.equal(framed.style.get('--accent'), '#e86f33');
    const top = fakeEnv({ framed: false, storage: { ...CACHED } });
    createClaudeHub(top.win);
    assert.equal(top.style.size, 0);
  });

  it('keeps the cached set while it waits, then drops it when no welcome comes', async () => {
    const { env } = await connected({}, { storage: { ...CACHED } });
    assert.equal(env.style.get('--accent'), '#e86f33');
    env.endWait();
    assert.equal(env.style.size, 0);
    assert.equal(env.storage['claude-hub:vars'], undefined);
  });

  it('removes the vars on a theme.changed with no vars from a hub with no registry', async () => {
    const { env } = await connected();
    env.fromHub(themeEvent({ theme: 'dark', colorTheme: 'ember', vars: VARS }));
    env.fromHub(welcome());
    env.fromHub(themeEvent({ theme: 'dark', colorTheme: 'ember' }));
    assert.equal(env.style.size, 0);
  });

  it('reports a user change once and does not echo a hub change', async () => {
    const { env, hub } = await connected();
    const b = binding();
    const report = hub.bindTheme(b);
    env.fromHub(themeEvent({ theme: 'light', colorTheme: 'ember' }));
    assert.deepEqual(b.sets, [{ theme: 'light', colorTheme: 'ember' }]);
    report();
    assert.deepEqual(env.sent().slice(1), []);
    b.state.colorTheme = 'ocean';
    report();
    report();
    assert.deepEqual(env.sent().slice(1), [{ type: 'hub:theme', theme: 'light', colorTheme: 'ocean' }]);
  });

  it('drops the old vars on a user change until the hub echoes the new ones', async () => {
    const { env, hub } = await connected();
    const b = binding();
    const report = hub.bindTheme(b);
    env.fromHub(themeEvent({ theme: 'dark', colorTheme: 'ember', vars: VARS }));
    b.state.theme = 'light';
    report();
    assert.equal(env.style.size, 0);
    env.fromHub(themeEvent({ theme: 'light', colorTheme: 'ember', vars: { '--accent': '#c85a1f' } }));
    assert.equal(env.style.get('--accent'), '#c85a1f');
  });

  it('subscribes theme.changed in hello when bound before load', async () => {
    const env = fakeEnv();
    const hub = createClaudeHub(env.win).connect();
    hub.bindTheme(binding());
    await settle();
    assert.deepEqual(env.sent()[0].subscribes, ['theme.changed']);
  });

  it('applies a theme that came before bindTheme', async () => {
    const { env, hub } = await connected();
    env.fromHub(themeEvent({ theme: 'light', colorTheme: 'ocean' }));
    const b = binding();
    hub.bindTheme(b);
    assert.deepEqual(b.state, { theme: 'light', colorTheme: 'ocean' });
  });

  it('hands the picker the hub themes once, after one sheet of swatch rules', async () => {
    const swatch = (accent) => ({ bg: '#111', accent, ink: '#eee', border: '#333' });
    const themes = [{ id: 'mine', label: 'Mine', swatch: { dark: swatch('#f0a'), light: swatch('#0af') } }];
    const { env, hub } = await connected();
    const before = [];
    hub.onThemes((list) => before.push(list));
    env.fromHub(welcome({ themes }));
    env.fromHub(welcome({ themes }));
    const after = [];
    hub.onThemes((list) => after.push(list));
    assert.deepEqual(before, [[{ id: 'mine', label: 'Mine' }]]);
    assert.deepEqual(after, before);
    assert.equal(env.sheets.length, 1);
    assert.equal(
      env.sheets[0].textContent,
      '.theme-swatch-mine { --sw-bg: #111; --sw-accent: #f0a; --sw-ink: #eee; --sw-border: #333; }\n' +
        'body.light .theme-swatch-mine { --sw-bg: #111; --sw-accent: #0af; --sw-ink: #eee; --sw-border: #333; }',
    );
  });

  it('never calls onThemes when the hub lists no themes or no welcome comes', async () => {
    for (const end of [(env) => env.fromHub(welcome()), (env) => env.endWait()]) {
      const { env, hub } = await connected();
      const calls = [];
      hub.onThemes((list) => calls.push(list));
      end(env);
      hub.onThemes((list) => calls.push(list));
      assert.deepEqual(calls, []);
      assert.equal(env.sheets.length, 0);
    }
  });
});

describe('actions', () => {
  it('resolves invoke on the result with the same id', async () => {
    const { env, hub } = await connected();
    env.fromHub(welcome({ actions: ['session.cost'] }));
    const result = hub.invoke('session.cost', { session: 's1' });
    const call = env.sent()[1];
    assert.deepEqual(call, { type: 'hub:invoke', id: call.id, action: 'session.cost', params: { session: 's1' } });
    env.fromHub({ type: 'hub:result', id: 'other', ok: false, reason: 'unhandled' });
    env.fromHub({ type: 'hub:result', id: call.id, ok: true, handledBy: 'cost' });
    assert.deepEqual(await result, { id: call.id, ok: true, handledBy: 'cost' });
  });

  it('asks the hub for the URL with open: pane', async () => {
    const { env, hub } = await connected();
    env.fromHub(welcome({ actions: ['session.cost'] }));
    const result = hub.invoke('session.cost', { session: 's1' }, { open: 'pane' });
    const call = env.sent()[1];
    assert.deepEqual(call, {
      type: 'hub:invoke',
      id: call.id,
      action: 'session.cost',
      params: { session: 's1' },
      open: 'pane',
    });
    env.fromHub({
      type: 'hub:result',
      id: call.id,
      ok: true,
      handledBy: 'cost',
      url: 'http://localhost:3543/?session=s1',
    });
    assert.equal((await result).url, 'http://localhost:3543/?session=s1');
  });

  it('waits for welcome before it sends an invoke', async () => {
    const { env, hub } = await connected();
    hub.invoke('session.cost');
    assert.equal(env.sent().length, 1);
    env.fromHub(welcome({ actions: ['session.cost'] }));
    assert.equal(env.sent()[1].type, 'hub:invoke');
  });

  it('answers can from welcome.actions', async () => {
    const standalone = { 'project.memory': () => 'http://localhost:3544/' };
    const { env, hub } = await connected({ standalone });
    assert.equal(hub.can('session.cost'), false);
    env.fromHub(welcome({ actions: ['session.cost'] }));
    assert.equal(hub.can('session.cost'), true);
    assert.equal(hub.can('project.memory'), false);
  });

  it('takes new actions from hub:actions after welcome', async () => {
    const { env, hub } = await connected();
    env.fromHub({ type: 'hub:actions', actions: ['voice.dictate'] });
    assert.equal(hub.can('voice.dictate'), false);
    env.fromHub(welcome({ actions: ['voice.dictate', 'session.cost'] }));
    env.fromHub({ type: 'hub:actions', actions: ['session.cost'] });
    assert.deepEqual([hub.can('voice.dictate'), hub.can('session.cost')], [false, true]);
  });

  it('passes hub:action to its handler', async () => {
    const { env, hub } = await connected();
    const got = [];
    hub.handle('session.cost', (params, meta) => got.push([params, meta]));
    env.fromHub({ type: 'hub:action', id: '7', action: 'session.cost', params: { session: 's1' } });
    assert.deepEqual(got, [[{ session: 's1' }, { id: '7' }]]);
  });
});

describe('events', () => {
  it('publishes when live, and sends only the latest payload per topic that waited for welcome', async () => {
    const { env, hub } = await connected();
    hub.publish('session.changed', { sessionId: 'a' });
    hub.publish('session.changed', { sessionId: 'b' });
    assert.equal(env.sent().length, 1);
    env.fromHub(welcome());
    hub.publish('session.changed', { sessionId: 'c' });
    assert.deepEqual(env.sent().slice(1), [
      { type: 'hub:publish', topic: 'session.changed', payload: { sessionId: 'b' } },
      { type: 'hub:publish', topic: 'session.changed', payload: { sessionId: 'c' } },
    ]);
  });

  it('drops a publish when no welcome comes', async () => {
    const { env, hub } = await connected();
    hub.publish('session.changed', { sessionId: 'a' });
    env.endWait();
    env.fromHub(welcome());
    hub.publish('session.changed', null);
    assert.deepEqual(env.sent().slice(1), [{ type: 'hub:publish', topic: 'session.changed', payload: null }]);
  });
});

describe('keys', () => {
  it('names combos like the hub', () => {
    assert.equal(comboOf(ctrlAlt('P', 'KeyP')), 'ctrl+alt+p');
    assert.equal(comboOf(ctrlAlt('π', 'KeyP')), 'ctrl+alt+p');
    assert.equal(comboOf({ ...NO_MODS, key: '¡', code: 'Digit1', altKey: true }), 'alt+1');
    assert.equal(comboOf(ctrlAlt('ArrowLeft', 'ArrowLeft')), 'ctrl+alt+ArrowLeft');
    assert.equal(comboOf({ ...NO_MODS, key: ' ', code: 'Space', ctrlKey: true, shiftKey: true }), 'ctrl+shift+Space');
    assert.equal(comboOf({ ...ctrlAlt('K', 'KeyK'), shiftKey: true, metaKey: true }), 'ctrl+alt+shift+meta+k');
  });

  it('names an AltGr character by the character', () => {
    const altGr = (key, code) => ({ ...ctrlAlt(key, code), getModifierState: (m) => m === 'AltGraph' });
    assert.equal(comboOf(altGr('ą', 'KeyA')), 'ctrl+alt+ą');
    assert.equal(comboOf(altGr('w', 'KeyW')), 'ctrl+alt+w');
    assert.equal(comboOf(ctrlAlt('ф', 'KeyA')), 'ctrl+alt+a');
  });

  it('names a key on a non-Latin layout by its US place, and a Latin one by its character', () => {
    const ctrl = (key, code) => ({ ...NO_MODS, key, code, ctrlKey: true });
    assert.equal(comboOf(ctrl('б', 'Comma')), 'ctrl+,');
    assert.equal(comboOf(ctrl('ж', 'Semicolon')), 'ctrl+;');
    assert.equal(comboOf(ctrl(',', 'KeyM')), 'ctrl+,');
    assert.equal(comboOf(ctrl(';', 'Comma')), 'ctrl+;');
    assert.equal(comboOf(ctrl('&', 'Digit1')), 'ctrl+1');
    assert.equal(comboOf(ctrl('à', 'Digit0')), 'ctrl+0');
  });

  it('works from its source text alone, as cck runs it in a sandboxed frame', () => {
    const copy = new Function(`return ${comboOf}`)();
    assert.equal(copy({ ...NO_MODS, key: 'б', code: 'Comma', ctrlKey: true }), 'ctrl+,');
  });

  it('gives the US physical key of a combo key', () => {
    const { codeOf } = require('../src/keys');
    for (const [key, code] of [
      ['p', 'KeyP'],
      ['0', 'Digit0'],
      [',', 'Comma'],
      ['\\', 'Backslash'],
      ['ArrowLeft', null],
    ]) {
      assert.equal(codeOf(key), code);
      if (code && !/^(Key|Digit)/.test(code))
        assert.equal(comboOf({ ...NO_MODS, key: 'ж', code, ctrlKey: true }), `ctrl+${key}`);
    }
  });

  it('gives the same comboOf from the client, the stub and the global', () => {
    const env = fakeEnv({ framed: false });
    const events = [ctrlAlt('π', 'KeyP'), ctrlAlt('ArrowLeft', 'ArrowLeft'), { ...NO_MODS, key: '?', code: 'Slash' }];
    for (const e of events) {
      assert.equal(stub.comboOf(e), comboOf(e), JSON.stringify(e));
      assert.equal(stub.createClaudeHub(env.win).comboOf(e), comboOf(e));
      assert.equal(createClaudeHub(env.win).comboOf(e), comboOf(e));
    }
  });

  it('forwards only welcome.forward, as a hub:keydown', async () => {
    const { env } = await connected();
    env.fromHub(welcome({ forward: ['ctrl+alt+p'] }));
    assert.equal(env.key(ctrlAlt('p', 'KeyP')).prevented, true);
    const keydown = { type: 'hub:keydown', key: 'p', code: 'KeyP', ctrl: true, alt: true, shift: false, meta: false };
    assert.deepEqual(env.sent()[1], keydown);
    assert.equal(env.key(ctrlAlt('n', 'KeyN')).prevented, false);
    assert.equal(env.key({ key: 'j', code: 'KeyJ' }).prevented, false);
  });

  it('tells a key-eating element which keys it forwards', async () => {
    const { env, hub } = await connected();
    env.fromHub(welcome({ forward: ['ctrl+alt+k'] }));
    assert.equal(hub.forwards(ctrlAlt('k', 'KeyK')), true);
    assert.equal(hub.forwards(ctrlAlt('p', 'KeyP')), false);
    assert.deepEqual(hub.forwardCombos(), ['ctrl+alt+k']);
    const alone = await connected({}, { config: { enabled: false } });
    assert.equal(alone.hub.forwards(ctrlAlt('k', 'KeyK')), false);
    assert.deepEqual(alone.hub.forwardCombos(), []);
  });

  it('names the keys of a combo for a help row', () => {
    assert.deepEqual(keyParts('ctrl+alt+p', false), ['Ctrl', 'Alt', 'P']);
    assert.deepEqual(keyParts('ctrl+alt+p', true), ['⌃', '⌥', 'P']);
    assert.deepEqual(keyParts('ctrl+alt+ArrowLeft', false), ['Ctrl', 'Alt', '←']);
    assert.deepEqual(keyParts('alt+{n}', false), ['Alt', '1…9']);
    assert.deepEqual(keyParts('ctrl+shift+meta+F2', true), ['⌃', '⇧', '⌘', 'F2']);
  });

  it('gives voiceCommands from welcome.voice', async () => {
    const { env, hub } = await connected();
    assert.deepEqual(hub.voiceCommands(), [], 'before welcome');
    env.fromHub(welcome({ voice: [{ say: 'next', help: 'Opens the next', action: 'x' }, { say: 1 }, null] }));
    assert.deepEqual(hub.voiceCommands(), [{ say: 'next', help: 'Opens the next' }]);
    const old = await connected();
    old.env.fromHub(welcome({}));
    assert.deepEqual(old.hub.voiceCommands(), [], 'a hub that sends no voice');
  });

  it('gives keyLabel from welcome.keys', async () => {
    const keys = { 'hub.projectPicker': 'ctrl+alt+o', 'hub.appByNumber': 'alt+{n}', 'hub.configDirPicker': null };
    const { env, hub } = await connected();
    assert.equal(hub.keyLabel('hub.projectPicker'), null, 'before welcome');
    env.fromHub(welcome({ keys: { ...keys, 'hub.prevApp': 7 } }));
    assert.deepEqual(hub.keyLabel('hub.projectPicker'), ['Ctrl', 'Alt', 'O']);
    assert.deepEqual(hub.keyLabel('hub.appByNumber'), ['Alt', '1…9']);
    assert.deepEqual(hub.keyLabel('hub.configDirPicker'), []);
    assert.equal(hub.keyLabel('hub.prevApp'), null, 'not a combo');
    assert.equal(hub.keyLabel('hub.nope'), null);
    assert.equal(hub.keyLabel(['hub.projectPicker', 'hub.nope']), null);
    assert.deepEqual(hub.keyLabel(['hub.projectPicker', 'hub.configDirPicker']), ['Ctrl', 'Alt', 'O']);

    const mac = await connected({}, { platform: 'MacIntel' });
    mac.env.fromHub(welcome({ keys }));
    assert.deepEqual(mac.hub.keyLabel('hub.projectPicker'), ['⌃', '⌥', 'O']);
    const alone = await connected({}, { config: { enabled: false } });
    assert.equal(alone.hub.keyLabel('hub.projectPicker'), null);
  });
});

describe('key labels, hub to app', () => {
  const { MATRIX, loadHubKeys } = require('../../../test/helpers/hub-keys');

  it('labels each hub action as the hub binds it', async () => {
    const { env, hub } = await connected();
    env.fromHub(welcome({ keys: loadHubKeys().actionKeys() }));
    assert.deepEqual(hub.keyLabel('hub.prevApp'), ['Ctrl', 'Alt', '←']);
    assert.deepEqual(hub.keyLabel(['hub.prevApp', 'hub.nextApp']), ['Ctrl', 'Alt', '←/→']);
    assert.deepEqual(hub.keyLabel('hub.appByNumber'), ['Alt', '1…9']);
  });

  it('merges a shared row with one key gone, or different modifiers', async () => {
    for (const [keys, label] of [
      [{ 'hub.prevApp': null, 'hub.nextApp': 'ctrl+alt+ArrowRight' }, ['Ctrl', 'Alt', '→']],
      [{ 'hub.prevApp': 'ctrl+alt+j', 'hub.nextApp': 'ctrl+alt+k' }, ['Ctrl', 'Alt', 'J/K']],
      [{ 'hub.prevApp': 'ctrl+j', 'hub.nextApp': 'ctrl+alt+k' }, ['Ctrl', 'J/Alt+K']],
      [{ 'hub.prevApp': 'alt+j', 'hub.nextApp': 'ctrl+alt+ArrowRight' }, ['Alt+J/Ctrl+Alt+→']],
      [{ 'hub.prevApp': null, 'hub.nextApp': null }, []],
    ]) {
      const { env, hub } = await connected();
      env.fromHub(welcome({ keys }));
      assert.deepEqual(hub.keyLabel(['hub.prevApp', 'hub.nextApp']), label, JSON.stringify(keys));
    }
  });

  it('labels a remap, and an action that lost its default combo has none', async () => {
    const hubKeys = loadHubKeys({ keys: MATRIX.remap.keys });
    const { env, hub } = await connected();
    env.fromHub(welcome({ keys: hubKeys.actionKeys() }));
    assert.deepEqual(hub.keyLabel('hub.projectPicker'), ['Ctrl', 'Alt', 'O']);
    assert.deepEqual(hub.keyLabel('hub.nextApp'), ['Ctrl', 'Alt', 'A']);
    assert.deepEqual(hub.keyLabel('hub.appLauncher'), [], 'nextApp took Ctrl+Alt+A');
    assert.deepEqual(hub.keyLabel('hub.configDirPicker'), []);
    assert.deepEqual(hub.keyLabel('hub.appByNumber'), ['Ctrl', 'Shift', '1…9']);
  });
});

describe('key matrix, app to hub', () => {
  const { ROW_SETS, loadHubKeys, eventOf } = require('../../../test/helpers/hub-keys');

  for (const { keys, rows } of ROW_SETS) {
    const hubs = { win: loadHubKeys({ keys }), mac: loadHubKeys({ platform: 'mac', keys }) };
    for (const row of rows) {
      it(row.name, { todo: row.todo }, async () => {
        const hubKeys = hubs[row.platform];
        const { env } = await connected();
        env.fromHub(welcome({ forward: Object.keys(hubKeys.bindings()) }));
        const press = env.key(eventOf(row));
        const forwarded = env.sent().slice(1);
        assert.equal(press.prevented, row.expect !== 'text', 'the app keeps the press');
        assert.equal(forwarded.length, row.expect === 'text' ? 0 : 1);
        if (forwarded.length) assert.equal(hubKeys.actionOfForwarded(forwarded[0]), row.expect);
      });
    }
  }
});

describe('other messages', () => {
  it('sends closeGuard and openExternal to the hub, and opens a window standalone', async () => {
    const { env, hub } = await connected();
    assert.equal(hub.inHub, true);
    hub.closeGuard(true);
    hub.openExternal('https://example.com/');
    assert.deepEqual(env.sent().slice(1), [
      { type: 'hub:closeGuard', on: true },
      { type: 'hub:openExternal', url: 'https://example.com/' },
    ]);
    const alone = await connected({}, { config: { enabled: false } });
    assert.equal(alone.hub.inHub, false);
    alone.hub.closeGuard(true);
    alone.hub.openExternal('https://example.com/');
    assert.deepEqual(alone.env.sent(), []);
    assert.deepEqual(alone.env.opened, [['https://example.com/', '_blank', 'noopener']]);
  });

  it('opens links to other sites outside the hub and keeps app and local links', async () => {
    const { env } = await connected();
    assert.equal(env.click('https://example.com/').defaultPrevented, false);
    env.fromHub(welcome({ origins: [APP, 'http://localhost:3543'] }));
    const svgHref = { baseVal: 'https://git.example.com/svg' };
    const out = [
      env.click('https://git.example.com/mr/1'),
      env.click('https://git.example.com/mr/2', { type: 'auxclick' }),
      env.click(`${HUB}/`),
      env.click('http://localhost:3543/', { attrs: { target: '_blank' } }),
      env.click(svgHref, { attrs: { href: svgHref.baseVal } }),
    ];
    const kept = [
      env.click(`${APP}/#s=1`),
      env.click('http://localhost:3543/?session=s1'),
      env.click('file:///C:/x.md'),
      env.click('https://example.com/', { prevented: true }),
      env.click('https://example.com/', { type: 'auxclick', button: 2 }),
      env.click('https://example.com/x.zip', { attrs: { download: '' } }),
      env.click('https://example.com/', { attrs: { target: 'inner' } }),
    ];
    assert.deepEqual(
      out.map((e) => e.defaultPrevented),
      [true, true, true, true, true],
    );
    assert.deepEqual(
      kept.map((e) => e.defaultPrevented),
      [false, false, false, true, false, false, false],
    );
    assert.deepEqual(
      env
        .sent()
        .filter((m) => m.type === 'hub:openExternal')
        .map((m) => m.url),
      [
        'https://git.example.com/mr/1',
        'https://git.example.com/mr/2',
        `${HUB}/`,
        'http://localhost:3543/',
        'https://git.example.com/svg',
      ],
    );
  });

  it('opens a link once when the app also opens it from its click handler', async () => {
    const { env, hub } = await connected();
    env.fromHub(welcome());
    env.click('https://example.com/');
    hub.openExternal('https://example.com');
    env.endWait();
    hub.openExternal('https://example.com/');
    assert.equal(env.sent().filter((m) => m.type === 'hub:openExternal').length, 2);
  });

  it('leaves links alone standalone', async () => {
    const { env } = await connected({}, { config: { enabled: false } });
    assert.equal(env.click('https://example.com/').defaultPrevented, false);
    assert.deepEqual(env.opened, []);
  });

  it('resolves terminalToken with the answer, null on timeout, and null standalone', async () => {
    const { env, hub } = await connected();
    const first = hub.terminalToken();
    const second = hub.terminalToken();
    await settle();
    assert.deepEqual(env.sent().slice(1), [{ type: 'hub:terminalToken' }, { type: 'hub:terminalToken' }]);
    env.fromHub({ type: 'hub:terminalToken', token: 'abc' });
    assert.deepEqual(await Promise.all([first, second]), ['abc', 'abc']);
    const late = hub.terminalToken();
    await settle();
    env.endWait();
    assert.equal(await late, null);
    const alone = await connected({}, { config: { enabled: false } });
    assert.equal(await alone.hub.terminalToken(), null);
  });

  it('asks for the terminal token once /hub-config answers, not before', async () => {
    const env = fakeEnv();
    const hub = createClaudeHub(env.win).connect();
    const token = hub.terminalToken();
    await settle();
    assert.ok(env.sent().some((m) => m.type === 'hub:terminalToken'));
    env.fromHub({ type: 'hub:terminalToken', token: 'abc' });
    assert.equal(await token, 'abc');
  });
});

describe('standalone', () => {
  for (const [name, envOpts] of [
    ['enabled: false', { config: { enabled: false } }],
    ['top window', { framed: false }],
  ]) {
    it(`sends nothing and uses the standalone map (${name})`, async () => {
      const standalone = { 'session.cost': (p) => `http://localhost:3543/?session=${p.session}` };
      const { env, hub } = await connected({ standalone }, envOpts);
      assert.equal(hub.status, 'standalone');
      assert.equal(env.key(ctrlAlt('p', 'KeyP')).prevented, false);
      assert.deepEqual(await hub.invoke('session.cost', { session: 's1' }), { ok: true, handledBy: 'standalone' });
      assert.deepEqual(env.opened, [['http://localhost:3543/?session=s1', '_blank', 'noopener']]);
      assert.equal(hub.can('session.cost'), true);
      assert.equal(hub.can('project.memory'), false);
      assert.deepEqual(env.sent(), []);
    });
  }

  it('gives the standalone URL for open: pane and opens no window', async () => {
    const standalone = { 'session.cost': () => 'http://localhost:3543/' };
    const { env, hub } = await connected({ standalone }, { config: { enabled: false } });
    assert.deepEqual(await hub.invoke('session.cost', {}, { open: 'pane' }), {
      ok: true,
      handledBy: 'standalone',
      url: 'http://localhost:3543/',
    });
    assert.deepEqual(env.opened, []);
  });

  it('reads a standalone function at call time', async () => {
    const urls = {};
    const standalone = () => (urls.cost ? { 'session.cost': () => urls.cost } : {});
    const { env, hub } = await connected({ standalone }, { config: { enabled: false } });
    assert.equal(hub.can('session.cost'), false);
    urls.cost = 'http://localhost:3543/';
    assert.equal(hub.can('session.cost'), true);
    await hub.invoke('session.cost', {});
    assert.deepEqual(env.opened, [['http://localhost:3543/', '_blank', 'noopener']]);
  });

  it('removes the cached set when framed by a page that is not the hub', async () => {
    const { env } = await connected({}, { config: { enabled: false }, storage: { ...CACHED } });
    assert.equal(env.style.size, 0);
  });
});

describe('nested page', () => {
  const CCK = 'http://localhost:3541';

  it('says hello to the hub at the top, not to the page around it, and goes live', async () => {
    const { env, hub } = await connected({}, { nested: true, ancestors: [CCK, HUB] });
    assert.deepEqual(env.posts(), [{ msg: { type: 'hub:hello', protocol: [1], subscribes: [] }, origin: HUB }]);
    assert.deepEqual(env.middle.sent, []);
    env.fromHub(welcome(), { source: env.middle });
    assert.equal(hub.status, 'waiting');
    env.fromHub(welcome());
    assert.equal(hub.status, 'live');
  });

  it('paints the cached set from the first paint and keeps the hub theme after welcome', async () => {
    const { env } = await connected({}, { nested: true, ancestors: [CCK, HUB], storage: { ...CACHED } });
    assert.equal(env.style.get('--accent'), '#e86f33');
    env.fromHub(welcome());
    env.fromHub(themeEvent({ theme: 'dark', colorTheme: 'ember', vars: VARS }));
    env.endWait();
    assert.equal(env.style.get('--accent'), '#e86f33');
    assert.equal(JSON.parse(env.storage['claude-hub:vars']).origin, HUB);
  });

  it('runs standalone at once and paints no cached set when the hub is not the top window', async () => {
    const { env, hub } = await connected({}, { nested: true, ancestors: [CCK], storage: { ...CACHED } });
    assert.equal(hub.status, 'standalone');
    assert.equal(hub.inHub, false);
    assert.equal(env.style.size, 0);
    assert.deepEqual(env.sent(), []);
    assert.deepEqual(env.middle.sent, []);
    assert.equal(env.storage['claude-hub:vars'], CACHED['claude-hub:vars']);
  });

  it('hands the host the presses it claims, after the hub combos', async () => {
    const { env } = await connected({}, { nested: true, ancestors: [CCK, HUB] });
    env.fromHub(welcome({ forward: ['ctrl+alt+p'] }));
    const altW = { altKey: true, key: 'w', code: 'KeyW' };
    assert.equal(env.key(altW).prevented, false);
    const keys = [
      { altKey: true, key: 'Unidentified', code: 'KeyW' },
      { ctrlKey: true, key: '=', code: '' },
      { ctrlKey: true, altKey: true, key: 'Unidentified', code: 'KeyP' },
    ];
    env.fromHub({ type: 'hub:hostKeys', keys }, { source: {}, origin: CCK });
    env.fromHub({ type: 'hub:hostKeys', keys }, { source: env.middle, origin: CCK });
    env.fromHub({ type: 'hub:hostKeys', keys }, { source: env.middle, origin: CCK });
    assert.deepEqual(env.middle.sent, [{ msg: { type: 'hub:hostReady', releases: true }, origin: CCK }]);
    env.middle.sent.length = 0;
    assert.equal(env.key({ ...altW, key: '∑' }).prevented, true);
    assert.equal(env.key({ ctrlKey: true, key: '=', code: 'Equal' }).prevented, true);
    assert.equal(env.key({ ...altW, target: { closest: () => ({}) } }).prevented, false);
    assert.equal(env.key({ ...altW, defaultPrevented: true }).prevented, false);
    assert.equal(env.key({ key: 'w', code: 'KeyW' }).prevented, false);
    env.key({ ctrlKey: true, altKey: true, key: 'p', code: 'KeyP' });
    assert.deepEqual(
      env.middle.sent.map((s) => [s.msg.type, s.msg.code, s.origin]),
      [
        ['hub:hostKey', 'KeyW', CCK],
        ['hub:hostKey', 'Equal', CCK],
      ],
    );
    assert.equal(env.sent().filter((m) => m.type === 'hub:keydown').length, 1);
  });

  describe('Ctrl+Tab, the strip of sessions of the host', () => {
    const TAB = { ctrlKey: true, key: 'Tab', code: 'Tab' };
    const FIELD = { closest: () => ({}) };
    const open = async (opts = {}) => {
      const { env } = await connected(opts, { nested: true, ancestors: [CCK, HUB] });
      env.fromHub(welcome({ forward: ['ctrl+alt+p'] }));
      const keys = [{ ctrlKey: true, key: 'Unidentified', code: 'Tab' }];
      env.fromHub({ type: 'hub:hostKeys', keys }, { source: env.middle, origin: CCK });
      env.middle.sent.length = 0;
      const told = () => env.middle.sent.splice(0).map((s) => s.msg.release ?? s.msg.key);
      return { env, told };
    };

    it('hands over every key until the release of Ctrl, which it tells once', async () => {
      const { env, told } = await open();
      const idle = env.listening();
      env.keyup('Control');
      assert.deepEqual(told(), []);
      assert.equal(env.key({ ...TAB, target: FIELD }).prevented, true);
      assert.equal(env.key({ ctrlKey: true, key: 'c', code: 'KeyC', target: FIELD }).prevented, true);
      assert.equal(env.key(ctrlAlt('p', 'KeyP')).prevented, true);
      env.keyup('Tab');
      env.keyup('Control');
      env.keyup('Control');
      assert.deepEqual(told(), ['Tab', 'c', 'p', 'key']);
      assert.equal(env.sent().filter((m) => m.type === 'hub:keydown').length, 0);
      assert.equal(env.key({ ctrlKey: true, key: 'c', code: 'KeyC' }).prevented, false);
      assert.equal(env.listening(), idle);
    });

    it('tells of a lost focus, and of nothing after Esc', async () => {
      const { env, told } = await open();
      env.key(TAB);
      env.blur();
      assert.deepEqual(told(), ['Tab', 'blur']);
      env.key(TAB);
      assert.equal(env.key({ key: 'Escape', code: 'Escape' }).prevented, true);
      env.keyup('Control');
      env.blur();
      assert.deepEqual(told(), ['Tab', 'Escape']);
    });

    for (const e of [
      { key: 'a', code: 'KeyA' },
      { shiftKey: true, key: 'Shift', code: 'ShiftLeft' },
    ]) {
      it(`takes ${e.key} without Ctrl as a lost release and leaves it to the page`, async () => {
        const { env, told } = await open();
        env.key(TAB);
        assert.equal(env.key(e).prevented, false);
        assert.deepEqual(told(), ['Tab', 'lost']);
        assert.equal(env.key(e).prevented, false);
        assert.deepEqual(told(), []);
      });
    }

    it('takes the key from a frame of the app only when the app replays the release too', async () => {
      const old = await open();
      assert.equal(old.env.key({ ...TAB, isTrusted: false }).prevented, false);
      assert.deepEqual(old.told(), []);
      const { env, told } = await open({ replaysRelease: true });
      assert.equal(env.key({ ...TAB, isTrusted: false }).prevented, true);
      env.keyup('Control');
      assert.deepEqual(told(), ['Tab', 'key']);
    });

    it('leaves the key to a page that uses it, and to a page whose host does not claim it', async () => {
      const { env, told } = await open();
      env.key({ ...TAB, defaultPrevented: true });
      env.fromHub({ type: 'hub:hostKeys', keys: [] }, { source: env.middle, origin: CCK });
      assert.equal(env.key(TAB).prevented, false);
      env.keyup('Control');
      assert.deepEqual(told(), []);
    });
  });

  it('asks the host for the plain keys the app names', async () => {
    const { env } = await connected({ plainHostKeys: ['\\'] }, { nested: true, ancestors: [CCK, HUB] });
    env.fromHub(welcome());
    env.fromHub({ type: 'hub:hostKeys', keys: [{ key: '\\', code: '' }] }, { source: env.middle, origin: CCK });
    assert.deepEqual(env.middle.sent, [
      { msg: { type: 'hub:hostReady', releases: true, plainKeys: ['\\'] }, origin: CCK },
    ]);
    env.middle.sent.length = 0;
    assert.equal(env.key({ key: '\\', code: 'Backslash' }).prevented, true);
    assert.deepEqual(
      env.middle.sent.map((s) => [s.msg.type, s.msg.key]),
      [['hub:hostKey', '\\']],
    );
  });

  it('ignores host keys in a tab', async () => {
    const { env } = await connected();
    env.fromHub(welcome());
    env.fromHub({
      type: 'hub:hostKeys',
      keys: [
        { altKey: true, key: 'Unidentified', code: 'KeyW' },
        { ctrlKey: true, key: 'Unidentified', code: 'Tab' },
      ],
    });
    assert.equal(env.key({ ctrlKey: true, key: 'Tab', code: 'Tab' }).prevented, false);
    assert.equal(env.key({ altKey: true, key: 'w', code: 'KeyW' }).prevented, false);
    assert.deepEqual(
      env.sent().filter((m) => m.type.startsWith('hub:host')),
      [],
    );
  });

  it('paints no cached set that another hub origin sent', () => {
    const env = fakeEnv({
      ancestors: [HUB],
      storage: { 'claude-hub:vars': JSON.stringify({ origin: 'http://localhost:4540', vars: VARS }) },
    });
    createClaudeHub(env.win);
    assert.equal(env.style.size, 0);
  });
});

describe('mod', () => {
  const modWin = (assets, readyState = 'loading') => {
    const written = [];
    const appended = [];
    const errors = [];
    const el = (tag) => {
      const t = { tagName: tag.toUpperCase() };
      Object.defineProperty(t, 'outerHTML', { get: () => `<${tag} ${JSON.stringify({ ...t, tagName: undefined })}>` });
      return t;
    };
    const win = {
      ClaudeHubMods: assets,
      console: { error: (...a) => errors.push(a) },
      document: {
        readyState,
        createElement: el,
        write: (html) => written.push(html),
        head: { appendChild: (t) => appended.push(t) },
        body: { appendChild: (t) => appended.push(t) },
      },
    };
    return { win, written, appended, errors };
  };
  const ASSETS = { mods: [{ id: 'xmas', version: 'v1' }], css: ['/mods/xmas/a.css'], js: ['/mods/xmas/b.js'] };

  it('writes a stylesheet and a deferred script per file while the page loads', () => {
    const { win, written } = modWin(ASSETS);
    const { mod } = createClaudeHub(win);
    assert.deepEqual(mod.list, ASSETS.mods);
    assert.equal(written.length, 1);
    assert.match(
      written[0],
      /^<link .*"rel":"stylesheet","href":"\/mods\/xmas\/a\.css".*<script .*"src":"\/mods\/xmas\/b\.js","defer":true/,
    );
  });

  it('appends the tags in order after the page loaded, and loads nothing with no mods', () => {
    const late = modWin(ASSETS, 'complete');
    createClaudeHub(late.win);
    assert.deepEqual(
      late.appended.map((t) => [t.tagName, t.async]),
      [
        ['META', undefined],
        ['LINK', undefined],
        ['SCRIPT', false],
      ],
    );
    const none = modWin(undefined);
    assert.deepEqual(createClaudeHub(none.win).mod.list, []);
    assert.deepEqual(none.written, []);
    assert.deepEqual(none.appended, []);
  });

  it('limits connections to the page origin before mod JS loads, and not for CSS alone', () => {
    const js = modWin(ASSETS);
    createClaudeHub(js.win);
    assert.deepEqual(
      js.appended.map((t) => [t.tagName, t.httpEquiv, t.content]),
      [['META', 'Content-Security-Policy', "connect-src 'self'"]],
    );
    const css = modWin({ ...ASSETS, js: [] });
    createClaudeHub(css.win);
    assert.deepEqual(css.appended, []);
    assert.equal(css.written.length, 1);
  });

  it('loads no mod and lists none under ?nomods', () => {
    const { win, written, appended } = modWin(ASSETS);
    win.location = { search: '?nomods=1' };
    assert.deepEqual(createClaudeHub(win).mod.list, []);
    assert.deepEqual([...written, ...appended], []);
  });

  it('loads no mod in a page nested inside an app page, and loads in the app tab', () => {
    const hubWin = {};
    const nested = modWin(ASSETS);
    Object.assign(nested.win, { top: hubWin, parent: {} });
    assert.deepEqual(createClaudeHub(nested.win).mod.list, []);
    assert.deepEqual([...nested.written, ...nested.appended], []);
    const tab = modWin(ASSETS);
    Object.assign(tab.win, { top: hubWin, parent: hubWin });
    assert.deepEqual(createClaudeHub(tab.win).mod.list, ASSETS.mods);
  });

  it('warns when a second wrap takes the same function', () => {
    const { win } = modWin(undefined);
    const warned = [];
    win.console.warn = (m) => warned.push(m);
    win.render = () => 'x';
    const { mod } = createClaudeHub(win);
    mod.wrap('render', (next) => next());
    assert.deepEqual(warned, []);
    mod.wrap('render', (next) => next());
    assert.match(warned[0], /wrap\(render\): two mods wrap it/);
  });

  it('sends a mod topic to the hub after hello, holding the latest one before it', async () => {
    const env = fakeEnv({ readyState: 'loading' });
    env.win.ClaudeHubMods = { mods: [{ id: 'xmas', version: 'v1' }] };
    const hub = createClaudeHub(env.win);
    const errors = [];
    env.win.console = { error: (...a) => errors.push(a) };
    assert.equal(hub.mod.send('xmas:level', 1), true);
    assert.equal(hub.mod.send('xmas:level', 2), true);
    assert.equal(hub.mod.send('other:level', 3), false);
    assert.equal(hub.mod.send('level', 3), false);
    assert.equal(errors.length, 2);
    hub.connect();
    env.load();
    await settle();
    hub.mod.send('xmas:done', true);
    assert.deepEqual(
      env.posts().filter((p) => p.msg.type === 'hub:mod'),
      [
        { msg: { type: 'hub:mod', topic: 'xmas:level', data: 2 }, origin: HUB },
        { msg: { type: 'hub:mod', topic: 'xmas:done', data: true }, origin: HUB },
      ],
    );
  });

  it('marks the page light or dark from the theme, and from the cache on the next load', async () => {
    const { env } = await connected();
    env.win.document.documentElement = { dataset: {} };
    env.fromHub(welcome());
    env.fromHub(themeEvent({ theme: 'light', colorTheme: 'ember' }));
    assert.equal(env.win.document.documentElement.dataset.hubMode, 'light');
    const next = fakeEnv({ storage: { ...env.storage } });
    next.win.document.documentElement = { dataset: {} };
    createClaudeHub(next.win);
    assert.equal(next.win.document.documentElement.dataset.hubMode, 'light');
  });

  it('wraps a global function in a chain, and runs the original when a wrapper throws first', () => {
    const { win, errors } = modWin(undefined);
    win.render = (n) => `card ${n}`;
    const { mod } = createClaudeHub(win);
    assert.equal(
      mod.wrap('render', (next, n) => `<b>${next(n)}</b>`),
      true,
    );
    assert.equal(
      mod.wrap('render', (next) => `[${next()}]`),
      true,
    );
    assert.equal(win.render(1), '[<b>card 1</b>]');
    mod.wrap('render', () => {
      throw new Error('boom');
    });
    assert.equal(win.render(2), '[<b>card 2</b>]');
    assert.equal(
      mod.wrap('missing', () => {}),
      false,
    );
    assert.equal(errors.length, 2);
  });

  it('returns what the original returned when a wrapper throws after calling it', () => {
    const { win, errors } = modWin(undefined);
    win.render = (n) => `card ${n}`;
    const { mod } = createClaudeHub(win);
    mod.wrap('render', (next, n) => {
      next(n);
      throw new Error('late');
    });
    assert.equal(win.render(3), 'card 3');
    assert.equal(errors.length, 1);
  });

  it('calls each listener of an event, keeps going past one that throws, and unsubscribes', () => {
    const { win, errors } = modWin(undefined);
    const { mod } = createClaudeHub(win);
    const got = [];
    mod.on('board.rendered', () => {
      throw new Error('bad');
    });
    const off = mod.on('board.rendered', (d) => got.push(d));
    mod.emit('board.rendered', 1);
    off();
    mod.emit('board.rendered', 2);
    mod.emit('nothing');
    assert.deepEqual(got, [1]);
    assert.equal(errors.length, 2);
  });

  it('gives the setting values of its mods, on <html> and in JS, and each change', async () => {
    const env = fakeEnv({ readyState: 'loading' });
    const attrs = {};
    env.win.document.documentElement = { dataset: {}, setAttribute: (k, v) => (attrs[k] = v) };
    env.win.ClaudeHubMods = { mods: [{ id: 'xmas', version: 'v1' }], settings: { xmas: { snow: true, size: 'big' } } };
    const hub = createClaudeHub(env.win);
    assert.deepEqual(hub.mod.settings, { xmas: { snow: true, size: 'big' } });
    assert.deepEqual(attrs, { 'data-hub-mod-xmas-snow': 'true', 'data-hub-mod-xmas-size': 'big' });
    const got = [];
    hub.mod.on('settings.changed', (d) => got.push(d));
    hub.connect();
    env.load();
    await settle();
    env.fromHub(welcome({ modSettings: { xmas: { snow: true, size: 'big' }, other: { x: 1 } } }));
    assert.deepEqual(got, []);
    env.fromHub({ type: 'hub:modSettings', settings: { xmas: { snow: false, size: 'big' }, other: { x: 2 } } });
    assert.deepEqual(got, [{ id: 'xmas', settings: { snow: false, size: 'big' } }]);
    assert.deepEqual(hub.mod.settings, { xmas: { snow: false, size: 'big' } });
    assert.equal(attrs['data-hub-mod-xmas-snow'], 'false');
    assert.deepEqual(Object.keys(attrs).length, 2);
  });

  it('has the same mod API in the stub, where it changes nothing', () => {
    const real = createClaudeHub(modWin(undefined).win).mod;
    const fake = stub.createClaudeHub(modWin(undefined).win).mod;
    assert.deepEqual(Object.keys(fake).sort(), Object.keys(real).sort());
    for (const k of Object.keys(real)) assert.equal(typeof fake[k], typeof real[k], k);
    assert.equal(
      fake.wrap('x', () => {}),
      false,
    );
    assert.equal(typeof fake.on('e', () => {}), 'function');
  });
});

// An app run alone serves the stub, so it must answer like the client does with no hub.
describe('stub', () => {
  const standalone = { 'session.cost': ({ id }) => `http://localhost:3543/?session=${id}` };
  const both = async () => {
    const real = await connected({ standalone }, { framed: false, config: {} });
    const env = fakeEnv({ framed: false });
    return { real, fake: { env, hub: stub.createClaudeHub(env.win).connect({ standalone }) } };
  };

  it('has the same API as the client', async () => {
    const { real, fake } = await both();
    assert.deepEqual(Object.keys(fake.hub).sort(), Object.keys(real.hub).sort());
    for (const k of Object.keys(real.hub)) assert.equal(typeof fake.hub[k], typeof real.hub[k], k);
  });

  it('answers like the client with no hub', async () => {
    const { real, fake } = await both();
    for (const { env, hub } of [real, fake]) {
      const e = ctrlAlt('p', 'KeyP');
      assert.deepEqual(
        {
          status: hub.status,
          inHub: hub.inHub,
          themes: hub.themes,
          can: [hub.can('session.cost'), hub.can('project.plugins')],
          forwards: hub.forwards(e),
          forwardCombos: hub.forwardCombos(),
          token: await hub.terminalToken(),
          cost: await hub.invoke('session.cost', { id: 's1' }),
          costPane: await hub.invoke('session.cost', { id: 's2' }, { open: 'pane' }),
          plugins: await hub.invoke('project.plugins', {}),
        },
        {
          status: 'standalone',
          inHub: false,
          themes: [],
          can: [true, false],
          forwards: false,
          forwardCombos: [],
          token: null,
          cost: { ok: true, handledBy: 'standalone' },
          costPane: { ok: true, handledBy: 'standalone', url: 'http://localhost:3543/?session=s2' },
          plugins: { ok: false, reason: 'unhandled' },
        },
      );
      hub.openExternal('https://example.com/');
      assert.deepEqual(env.opened, [
        ['http://localhost:3543/?session=s1', '_blank', 'noopener'],
        ['https://example.com/', '_blank', 'noopener'],
      ]);
      assert.equal(typeof hub.bindTheme({ get: () => ({}), set() {} }), 'function');
      assert.deepEqual(env.sent(), []);
    }
  });
});
