const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { source } = require('./helpers/hub-keys');

function hubPage({ motion = true } = {}) {
  const set = [];
  const posted = [];
  const stored = {};
  const ctx = {
    animations: 'system',
    window: motion ? { hubMotion: { set: (v) => set.push(v) } } : {},
    localStorage: { setItem: (k, v) => (stored[k] = v) },
    postToAll: (m) => posted.push(m.animations),
  };
  vm.runInNewContext(source('setAnimations'), ctx);
  return { set, posted, stored, setAnimations: ctx.setAnimations };
}

describe('the hub page animations choice', () => {
  it('applies, keeps and sends a new choice once', () => {
    const page = hubPage();
    page.setAnimations('on');
    page.setAnimations('on');
    assert.equal(page.set.at(-1), 'on');
    assert.equal(page.stored['hub-animations'], 'on');
    assert.deepEqual(page.posted, ['on']);
  });

  it('acts as System with a server that sends no value and serves no motion script', () => {
    const page = hubPage({ motion: false });
    page.setAnimations(undefined);
    assert.equal(page.stored['hub-animations'], 'system');
    assert.deepEqual(page.posted, []);
  });
});
