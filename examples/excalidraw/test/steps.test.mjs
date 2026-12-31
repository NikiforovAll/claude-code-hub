import assert from 'node:assert/strict';
import test from 'node:test';
import { stepsOf } from '../app/steps.mjs';

const idsOf = (steps) => steps.map((shapes) => shapes.map((e) => e.id));
const box = (id, more) => ({ id, type: 'rectangle', ...more });
const arrow = (id, from, to) => ({ id, type: 'arrow', startBinding: { elementId: from }, endBinding: { elementId: to } });
const label = (id, containerId) => ({ id, type: 'text', containerId });

test('a label comes with its shape, and an arrow after both of its ends', () => {
  const theirs = [box('old'), arrow('x', 'a', 'b'), label('lx', 'x'), box('a'), label('la', 'a'), box('b')];
  assert.deepEqual(idsOf(stepsOf([box('old')], theirs)), [['a', 'la'], ['b'], ['x', 'lx']]);
});

test('a frame comes before what is in it', () => {
  assert.deepEqual(idsOf(stepsOf([], [box('in', { frameId: 'f' }), { id: 'f', type: 'frame' }])), [['f'], ['in']]);
});

test('no steps when an old shape links to a new one, or nothing is new', () => {
  assert.deepEqual(stepsOf([arrow('x', 'a', 'b'), box('a')], [arrow('x', 'a', 'c'), box('a'), box('c')]), []);
  assert.deepEqual(stepsOf([box('a')], [box('a')]), []);
});

test('many shapes share the steps', () => {
  const steps = stepsOf([], Array.from({ length: 45 }, (_, n) => box(String(n))), 20);
  assert.equal(steps.length, 15);
  assert.equal(steps.flat().length, 45);
});
