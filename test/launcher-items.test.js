const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { cleanBlocks, cleanLauncherItems } = require('../lib/launcher-items');

describe('blocks of the terminal app', () => {
  it('keeps the named blocks, and gives none for an answer it does not know', () => {
    const list = { label: 'X blocks', badge: 'X', types: [{ type: 'x.files', title: 'Files', options: {} }, { type: 'x.a' }, null] };
    assert.deepEqual(cleanBlocks(list), { label: 'X blocks', badge: 'X', types: [{ type: 'x.files', title: 'Files' }] });
    for (const bad of [null, {}, { types: 'x' }, []]) assert.deepEqual(cleanBlocks(bad), { label: '', badge: '', types: [] });
  });
});

describe('launcher items', () => {
  it('keeps the known fields and ops, and drops rows with no id or name', () => {
    assert.equal(cleanLauncherItems(null), null);
    assert.deepEqual(cleanLauncherItems([{ id: 'a1', name: 'Changes', ops: ['restart', 'rm -rf'], extra: 1 }, { id: 'a2' }]), [
      { id: 'a1', name: 'Changes', kind: '', detail: '', state: '', path: '', ops: ['restart'] },
    ]);
  });

  it('keeps an open action with string params only', () => {
    const [row] = cleanLauncherItems([
      { id: 'a3', name: 'Daily', open: { action: 'session.open', params: { session: 's1', addon: 'a3', n: 1, long: 'x'.repeat(501) } } },
    ]);
    assert.deepEqual(row.open, { action: 'session.open', params: { session: 's1', addon: 'a3' } });
    for (const open of [{ action: '' }, { params: {} }, 'session.open']) {
      assert.equal('open' in cleanLauncherItems([{ id: 'a', name: 'b', open }])[0], false);
    }
    assert.deepEqual(cleanLauncherItems([{ id: 'a', name: 'b', open: { action: 'x', params: ['y'] } }])[0].open, { action: 'x', params: {} });
  });
});
