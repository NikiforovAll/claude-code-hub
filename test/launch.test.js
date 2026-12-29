const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { source } = require('./helpers/hub-keys');
const { pageManifest } = require('../lib/page-manifest');

function page({ href = 'http://localhost:3540/', live = ['kanban'], navigation = 'navigate', queued = [] } = {}) {
  const log = [];
  const ctx = {
    URL,
    log,
    location: { href, origin: 'http://localhost:3540' },
    history: { replaceState: (_, __, url) => log.push(`address ${url.pathname}${url.search}`) },
    performance: { getEntriesByType: () => [{ type: navigation }] },
    actions: { 'inbox.open': { app: 'kanban' }, 'session.approve': { app: 'kanban' } },
    liveApps: new Map(live.map((id) => [id, new Set()])),
    callOnHello: new Map(),
    switchTab: (id) => log.push(`tab ${id}`),
    onInvoke: ({ action }) => log.push(action),
  };
  ctx.window = {
    launchQueue: {
      setConsumer(fn) {
        ctx.launch = (targetURL) => fn({ targetURL });
        queued.forEach(ctx.launch);
      },
    },
  };
  vm.runInNewContext(`${source('invokeWhenLive')}\n${source('openLaunch')}\n${source('listenLaunches')}\nlistenLaunches();`, ctx);
  return ctx;
}

describe('taskbar menu', () => {
  it('opens in the window that is there', () => {
    const p = page();
    p.launch('http://localhost:3540/?open=cost');
    p.launch('http://localhost:3540/?open=inbox');
    p.launch('http://localhost:3540/');
    assert.deepEqual(p.log, ['tab cost', 'inbox.open']);
    assert.equal(p.callOnHello.size, 0);
  });

  it('opens on a new page, and cleans the address', () => {
    assert.deepEqual(page({ href: 'http://localhost:3540/?nomods&open=memory' }).log, ['tab memory', 'address /?nomods=']);
  });

  it('keeps the inbox for when its app is ready', () => {
    const p = page({ live: [] });
    p.launch('http://localhost:3540/?open=inbox');
    assert.equal(p.callOnHello.get('kanban').action, 'inbox.open');
  });

  it('does not repeat the last launch after a reload', () => {
    const p = page({ navigation: 'reload', queued: ['http://localhost:3540/?open=cost'] });
    assert.deepEqual(p.log, []);
    p.launch('http://localhost:3540/?open=cost');
    assert.deepEqual(p.log, ['tab cost']);
  });

  it('runs no other action from an address', () => {
    const p = page();
    p.launch('http://localhost:3540/?open=session.approve');
    assert.deepEqual(p.log, ['tab session.approve'], 'switchTab ignores an id that is no app');
  });

  it('lists the inbox and every enabled app', () => {
    const { shortcuts } = pageManifest([
      { id: 'kanban', name: 'Kanban', icon: 'columns' },
      { id: 'pads', name: 'Scratchpads', icon: 'rocket', hidden: true },
    ], { 'inbox.open': { app: 'kanban' } });
    assert.deepEqual(
      shortcuts.map((s) => [s.name, s.url, s.icons[0].src]),
      [
        ['Session inbox', '/?open=inbox', '/icons/open-inbox.png'],
        ['Kanban', '/?open=kanban', '/icons/open-columns.png'],
        ['Scratchpads', '/?open=pads', '/icons/open-puzzle.png'],
      ],
    );
    assert.deepEqual(pageManifest([], {}).shortcuts, []);
  });
});
