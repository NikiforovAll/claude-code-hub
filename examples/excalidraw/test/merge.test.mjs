import assert from 'node:assert/strict';
import test from 'node:test';
import { isChanged, merge, mergeState, readable, snapshot } from '../app/merge.mjs';

const box = (id, more = {}) => ({ id, type: 'rectangle', x: 0, y: 0, width: 100, height: 50, version: 1, versionNonce: 1, isDeleted: false, boundElements: [], ...more });
const text = (id, containerId, words = id) => box(id, { type: 'text', containerId, text: words, originalText: words });
const arrow = (id, from, to) => box(id, { type: 'arrow', startBinding: { elementId: from }, endBinding: { elementId: to } });
const edit = (e, change) => ({ ...e, version: e.version + 1, versionNonce: 7, ...change });

function run({ base, mine = base, theirs = base, busy }) {
  const result = merge({ base, synced: snapshot(base), mine, theirs, busy });
  const live = result.elements.filter((e) => !e.isDeleted);
  return { ...result, ids: live.map((e) => e.id), of: (id) => live.find((e) => e.id === id) };
}

const [a, b, c] = [box('a'), box('b'), box('c')];

test('nothing changed', () => {
  const r = run({ base: [a, b] });
  assert.deepEqual(r.elements, [a, b]);
  assert.deepEqual([r.added, r.changed, r.removed, r.conflicts], [[], [], [], []]);
});

test('only the user changed, added or deleted a shape', () => {
  const r = run({ base: [a, b], mine: [edit(a, { x: 9 }), edit(b, { isDeleted: true }), c] });
  assert.deepEqual(r.ids, ['a', 'c']);
  assert.equal(r.of('a').x, 9);
  assert.deepEqual(r.conflicts, []);
});

test('only the file changed a shape, and the editor gets a higher version', () => {
  const r = run({ base: [a, b], theirs: [{ ...a, x: 9 }, b] });
  assert.equal(r.of('a').x, 9);
  assert.ok(r.of('a').version > a.version);
  assert.deepEqual(r.changed, ['a']);
});

test('only the file added a shape, and it keeps its place in the order', () => {
  const r = run({ base: [a, b], theirs: [a, c, b] });
  assert.deepEqual(r.ids, ['a', 'c', 'b']);
  assert.deepEqual(r.added, ['c']);
});

test('only the file removed a shape', () => {
  const r = run({ base: [a, b], theirs: [a] });
  assert.deepEqual(r.ids, ['a']);
  assert.deepEqual(r.removed, ['b']);
});

test('the user and the file changed different shapes', () => {
  const r = run({ base: [a, b], mine: [edit(a, { x: 5 }), b], theirs: [a, { ...b, x: 6 }] });
  assert.deepEqual([r.of('a').x, r.of('b').x], [5, 6]);
  assert.deepEqual(r.conflicts, []);
});

test('both changed one shape: the shape of the user stays', () => {
  const r = run({ base: [a], mine: [edit(a, { x: 5 })], theirs: [{ ...a, x: 6 }] });
  assert.equal(r.of('a').x, 5);
  assert.deepEqual(r.conflicts, ['a']);
});

test('both made the same change: no conflict', () => {
  const r = run({ base: [a], mine: [edit(a, { x: 5 })], theirs: [{ ...a, x: 5 }] });
  assert.deepEqual(r.conflicts, []);
});

test('the user changed a shape that the file removed: it stays', () => {
  const r = run({ base: [a, b], mine: [a, edit(b, { x: 5 })], theirs: [a] });
  assert.equal(r.of('b').x, 5);
  assert.deepEqual(r.conflicts, ['b']);
});

test('the user deleted a shape that the file changed: it stays deleted', () => {
  for (const mine of [[edit(a, { isDeleted: true })], []]) {
    const r = run({ base: [a], mine, theirs: [{ ...a, x: 6 }] });
    assert.deepEqual(r.ids, []);
    assert.deepEqual(r.conflicts, ['a']);
  }
});

test('both added shapes', () => {
  assert.deepEqual(run({ base: [a], mine: [a, b], theirs: [a, c] }).ids.sort(), ['a', 'b', 'c']);
});

test('a shape that the user edits now is not touched', () => {
  const r = run({ base: [a], theirs: [{ ...a, x: 6 }], busy: new Set(['a']) });
  assert.equal(r.of('a').x, 0);
  assert.deepEqual(r.conflicts, ['a']);
});

test('the file put the shapes in another order', () => {
  assert.deepEqual(run({ base: [a, b, c], theirs: [c, a, b] }).ids, ['c', 'a', 'b']);
});

test('the file removed a box: its label goes, its arrow stays without that end', () => {
  const base = [box('web'), text('name', 'web'), box('api'), arrow('call', 'web', 'api')];
  const r = run({ base, theirs: base.filter((e) => e.id !== 'web') });
  assert.deepEqual(r.ids, ['api', 'call']);
  assert.equal(r.of('call').startBinding, null);
  assert.equal(r.of('call').endBinding.elementId, 'api');
});

test('the file removed a box while the user changed its label: the text stays on its own', () => {
  const base = [box('web'), text('name', 'web')];
  const r = run({ base, mine: [base[0], edit(base[1], { text: 'Shop', originalText: 'Shop' })], theirs: [base[1]] });
  assert.equal(r.of('name').text, 'Shop');
  assert.equal(r.of('name').containerId, null);
});

test('an arrow of the file and a label of the user on one box: the box knows both', () => {
  const base = [box('web'), box('api')];
  const r = run({ base, mine: [...base, text('name', 'web')], theirs: [...base, arrow('call', 'web', 'api')] });
  assert.deepEqual(r.of('web').boundElements.map((l) => l.id).sort(), ['call', 'name']);
  assert.deepEqual(r.of('api').boundElements, [{ id: 'call', type: 'arrow' }]);
});

test('an agent changes one of the two texts of a label', () => {
  const base = [text('t', null, 'Web shop')];
  for (const change of [{ text: 'Shop' }, { originalText: 'Shop' }]) {
    const t = run({ base, theirs: readable([{ ...base[0], ...change }], base) }).of('t');
    assert.deepEqual([t.text, t.originalText], ['Shop', 'Shop']);
  }
});

test('the inputs stay as they are, and a hostile id is only an id', () => {
  const base = [a, box('__proto__')];
  const before = JSON.stringify(base);
  const r = run({ base, theirs: [{ ...a, x: 1 }, box('constructor')] });
  assert.deepEqual(r.ids, ['a', 'constructor']);
  assert.equal(JSON.stringify(base), before);
});

test('isChanged sees a change, a new shape and a deleted one, but not a new version alone', () => {
  const synced = snapshot([a, b]);
  assert.equal(isChanged([a, b], synced), false);
  assert.equal(isChanged([edit(a, {}), b], synced), false);
  assert.equal(isChanged([edit(a, { x: 2 }), b], synced), true);
  assert.equal(isChanged([a, b, c], synced), true);
  assert.equal(isChanged([a, edit(b, { isDeleted: true })], synced), true);
  assert.equal(isChanged([a], synced), true);
});

test('settings of the file: the user\'s change stays, the rest follows the file', () => {
  const base = { viewBackgroundColor: '#fff', gridSize: 20, gridStep: undefined };
  const change = (mine, theirs) => mergeState({ base, synced: base, mine: { ...base, ...mine }, theirs: { ...base, ...theirs } });
  assert.deepEqual(change({}, { gridSize: 10 }), ['gridSize']);
  assert.deepEqual(change({ viewBackgroundColor: '#eee' }, { viewBackgroundColor: '#ddd', gridStep: 5 }), ['gridStep']);
  assert.deepEqual(change({}, { gridSize: undefined }), []);
});

test('a break inside a long word is no change of the text', () => {
  const wrapped = box('t', { type: 'text', text: 'extra\nordinary', originalText: 'extraordinary' });
  assert.equal(readable([wrapped])[0], wrapped);
});

test('readable drops what is not a shape', () => {
  assert.deepEqual(readable([null, 1, [], {}, a]).map((e) => e.id), ['a']);
  assert.deepEqual(readable(undefined), []);
});
