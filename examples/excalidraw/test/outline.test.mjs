import assert from 'node:assert/strict';
import test from 'node:test';
import { outline } from '../plugin/plugins/excalidraw/lib/outline.mjs';
import { addTo, emptyDrawing, parseDrawing } from '../plugin/plugins/excalidraw/lib/scene.mjs';

const at = { x: 0.4, y: 10, width: 200, height: 80 };

test('one line for each shape, with the label inside its box', () => {
  const elements = [
    { id: 'web', type: 'rectangle', ...at },
    { id: 't1', type: 'text', containerId: 'web', text: 'Web\nshop', originalText: 'Web shop', ...at },
    { id: 'db', type: 'ellipse', frameId: 'zone', ...at },
    { id: 'go', type: 'arrow', startBinding: { elementId: 'web' }, endBinding: { elementId: 'db' }, ...at },
    { id: 'zone', type: 'frame', name: 'Data', ...at },
    { id: 'old', type: 'rectangle', isDeleted: true, ...at },
    null,
  ];
  assert.deepEqual(outline({ elements }), [
    'web rectangle "Web shop" at 0,10 200x80 label t1',
    'db ellipse at 0,10 200x80 in zone',
    'go arrow web -> db at 0,10 200x80',
    'zone frame "Data" at 0,10 200x80',
  ]);
});

test('a label without its box still has a line, and a long text is cut', () => {
  const [line] = outline({ elements: [{ id: 't', type: 'text', containerId: 'gone', text: 'x'.repeat(200), ...at }] });
  assert.match(line, /^t text "x{80}…"/);
});

test('addTo keeps what is there, links new arrows, and refuses an id twice', () => {
  const one = addTo(emptyDrawing(), { elements: [{ id: 'a', type: 'rectangle' }] });
  const two = parseDrawing(addTo(one, { elements: [{ id: 'go', type: 'arrow' }], links: { a: ['go'] } }));
  assert.deepEqual(two.elements.map((e) => e.id), ['a', 'go']);
  assert.deepEqual(two.elements[0].boundElements, [{ id: 'go', type: 'arrow' }]);
  assert.throws(() => addTo(one, { elements: [{ id: 'a' }] }), /already/);
  assert.throws(() => addTo(one, { elements: [], links: { gone: ['go'] } }), /no longer/);
  assert.deepEqual(parseDrawing(addTo(one, { elements: [{ id: 'b' }] }, { replace: true })).elements.map((e) => e.id), ['b']);
});

test('parseDrawing says what is wrong', () => {
  assert.throws(() => parseDrawing('{'), /not valid JSON/);
  assert.throws(() => parseDrawing('{"elements": 1}'), /no list/);
});
