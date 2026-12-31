import assert from 'node:assert/strict';
import test from 'node:test';
import { arrowBetween, followChanges, originBeside, placeOnGrid, shapeErrors, sidesOf } from '../app/layout.mjs';

const box = (id, x, y, more = {}) => ({ id, type: 'rectangle', x, y, width: 200, height: 80, version: 1, boundElements: [], ...more });
const end = (a) => ({ x: a.x + a.points[1][0], y: a.y + a.points[1][1] });

test('an arrow goes from one outline to the other, with a small gap', () => {
  const a = arrowBetween(box('a', 0, 0), box('b', 400, 0));
  assert.deepEqual([a.x, a.y, end(a).x, end(a).y], [205, 40, 395, 40]);
  const down = arrowBetween(box('a', 0, 0, { type: 'ellipse' }), box('b', 0, 300, { type: 'diamond' }));
  assert.deepEqual([down.x, down.y, end(down).y].map(Math.round), [100, 85, 295]);
});

test('arrows between the same two boxes do not cover each other', () => {
  const arrows = [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }];
  const sides = sidesOf(arrows);
  const there = arrowBetween(box('a', 0, 0), box('b', 400, 0), sides.get(arrows[0]));
  const back = arrowBetween(box('b', 400, 0), box('a', 0, 0), sides.get(arrows[1]));
  assert.ok(Math.abs(there.y - back.y) > 20);
});

test('new boxes go on a grid beside the drawing, and a given position stays', () => {
  const start = originBeside([box('a', 0, 0)]);
  assert.ok(start.x > 200);
  const placed = placeOnGrid([box('b'), box('c', 5, 5), box('d'), box('e')].map((b) => ({ ...b })), start);
  assert.deepEqual([placed[1].x, placed[1].y], [5, 5]);
  assert.equal(new Set(placed.map((b) => `${b.x},${b.y}`)).size, 4);
});

test('wrong shapes give clear errors', () => {
  const errors = shapeErrors([{ id: 'a', colour: 'red' }, { type: 'arrow', from: 'a', to: 'x' }, { type: 'star' }, { id: 'a' }, null, { x: 1 }]);
  for (const part of ['unknown key colour', 'to names x', 'type must be', 'already used', 'not an object', 'both x and y']) assert.ok(errors.some((e) => e.includes(part)), part);
  assert.deepEqual(shapeErrors([{ type: 'arrow', from: 'a', to: 'b' }], [box('a', 0, 0), box('b', 0, 0)]), []);
  assert.match(shapeErrors([{ type: 'arrow', from: 'a', to: 'b' }], [box('a', 0, 0), box('b', 0, 0, { type: 'text' })])[0], /to names b, which is no box/);
});

test('a box that the file moved takes its label and its arrow along', () => {
  const a = box('a', 0, 0, { boundElements: [{ id: 't', type: 'text' }, { id: 'go', type: 'arrow' }] });
  const label = { id: 't', type: 'text', containerId: 'a', x: 50, y: 28, width: 100, height: 24, textAlign: 'center', verticalAlign: 'middle' };
  const b = box('b', 400, 0, { boundElements: [{ id: 'go', type: 'arrow' }] });
  const go = { id: 'go', type: 'arrow', ...arrowBetween(a, b), startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' } };
  const before = new Map([a, label, b, go].map((e) => [e.id, e]));
  const [a2, t2, b2, go2] = followChanges([{ ...a, y: 300 }, label, b, go], new Set(['a']), before);
  assert.equal(a2.y, 300);
  assert.equal(t2.y, 328);
  assert.equal(b2, b);
  assert.ok(go2.y > 80);
  assert.ok(Math.abs(end(go2).x - 400) < 60);
});
