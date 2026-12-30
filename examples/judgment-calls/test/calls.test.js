const { test } = require('node:test');
const assert = require('node:assert');
const { callsOf, withMarks, unsettledIn } = require('../calls.js');

const call = (title = 'When does it save?') => ({ input: 'call', state: 'open', data: { title, why: 'w', options: [{ name: 'A', cost: 'a' }, { name: 'B', cost: 'b' }] } });
const made = (data) => ({ input: 'made', state: 'open', data: { call: 'c1', ...data } });
const changed = (data) => ({ input: 'changed', state: 'open', data: { call: 'c1', why: 'later work', ...data } });
const change = (to, on = 'c1') => ({ action: 'change', data: { call: 'c1', on, to } });
const record = (requests, { marks, items = [] } = {}) => ({ requests, pushes: items.length ? [{ id: 'p1', items }] : [], ...(marks && { data: { marks } }) });
const first = (...args) => callsOf(record(...args))[0];

test('a logged call is new, and its first option is the choice', () => {
  const c = first({ c1: call() });
  assert.deepStrictEqual([c.state, c.choice, c.on, c.sentChange], ['new', 0, 'c1', null]);
});

test('a mark makes it seen or settled', () => {
  assert.strictEqual(first({ c1: call() }, { marks: { c1: { state: 'seen', on: 'c1' } } }).state, 'seen');
  const kept = first({ c1: call() }, { marks: { c1: { state: 'kept', on: 'c1' } } });
  assert.deepStrictEqual([kept.state, kept.kept], ['settled', true]);
});

test('a sent change waits until the agent reports it, and then is the choice', () => {
  const items = [change('B')];
  assert.strictEqual(first({ c1: call() }, { items }).sentChange, 1);
  const c = first({ c1: call(), m1: made({ option: 'B' }) }, { items });
  assert.deepStrictEqual([c.state, c.kept, c.choice, c.sentChange], ['settled', false, 1, null]);
});

test('a choice the user asked for stays theirs until the agent takes another', () => {
  const items = [change('B')];
  const marks = { c1: { state: 'kept', on: 'm1' } };
  const yours = first({ c1: call(), m1: made({ option: 'B' }) }, { items, marks });
  assert.deepStrictEqual([yours.kept, yours.yours], [true, true]);
  assert.strictEqual(first({ c1: call(), m1: made({ option: 'B' }), x1: changed({ option: 'A' }) }, { items }).yours, false);
  assert.strictEqual(first({ c1: call() }).yours, false);
});

test('a change to an option the call did not list adds it', () => {
  const c = first({ c1: call(), m1: made({ option: 'C' }) });
  assert.strictEqual(c.options[c.choice].name, 'C');
});

test('a changed call comes back with its reason, whatever the old mark says', () => {
  const c = first({ c1: call(), x1: changed({ option: 'B' }) }, { marks: { c1: { state: 'kept', on: 'c1' } } });
  assert.deepStrictEqual([c.state, c.reason, c.choice, c.on], ['changed', 'later work', 1, 'x1']);
});

test('a seen mark on a settled call opens it again', () => {
  assert.strictEqual(first({ c1: call(), m1: made({ option: 'A' }) }, { marks: { c1: { state: 'seen', on: 'm1' } } }).state, 'seen');
});

test('a cleared call goes away until the agent changes it', () => {
  const marks = { c1: { state: 'cleared', on: 'c1' } };
  assert.strictEqual(first({ c1: call() }, { marks }), undefined);
  assert.strictEqual(first({ c1: call(), x1: changed() }, { marks }).state, 'changed');
});

test('a kept call is sent until the agent changes it', () => {
  const items = [{ action: 'keep', data: { calls: [{ call: 'c1', on: 'c1' }] } }];
  assert.strictEqual(first({ c1: call() }, { marks: { c1: { state: 'kept', on: 'c1' } } }).sentKept, false);
  assert.strictEqual(first({ c1: call() }, { items }).sentKept, true);
  assert.strictEqual(first({ c1: call(), x1: changed() }, { items }).sentKept, false);
});

test('settled calls go last, and withdrawn ones go away', () => {
  const calls = callsOf(record({ c1: call(), c2: call(), c3: { ...call(), state: 'withdrawn' } }, { marks: { c1: { state: 'kept', on: 'c1' } } }));
  assert.deepStrictEqual(calls.map((c) => c.id), ['c2', 'c1']);
});

test('withMarks keeps the other marks and drops one on an older request', () => {
  const r = record({ c1: call(), x1: changed(), c2: call() }, { marks: { c2: { state: 'kept', on: 'c2' } } });
  assert.deepStrictEqual(withMarks(r, { c1: { state: 'kept', on: 'c1' } }), { c2: { state: 'kept', on: 'c2' } });
  assert.deepStrictEqual(withMarks(r, { c1: { state: 'seen', on: 'x1', extra: 1 } }).c1, { state: 'seen', on: 'x1' });
});

test('a call is unsettled until the user settles it or sends something on its latest request', () => {
  const count = (requests, more) => unsettledIn(record(requests, more));
  const marks = (state, on = 'c1') => ({ marks: { c1: { state, on } } });
  const keep = { action: 'keep', data: { calls: [{ call: 'c1', on: 'c1' }] } };
  const discuss = { action: 'discuss', data: { call: 'c1', on: 'c1', text: 'Why?' } };
  assert.strictEqual(count({}), 0);
  assert.strictEqual(count({ c1: call(), c2: call() }), 2);
  assert.strictEqual(count({ c1: call() }, marks('seen')), 1);
  assert.strictEqual(count({ c1: call() }, marks('kept')), 0);
  assert.strictEqual(count({ c1: call() }, marks('cleared')), 0);
  assert.strictEqual(count({ c1: { ...call(), state: 'withdrawn' } }), 0);
  for (const item of [change('B'), keep, discuss]) assert.strictEqual(count({ c1: call() }, { ...marks('seen'), items: [item] }), 0);
  assert.strictEqual(count({ c1: call(), m1: made({ option: 'B' }) }, { items: [change('B')] }), 0);
  assert.strictEqual(count({ c1: call(), x1: changed() }, { ...marks('kept'), items: [keep] }), 1);
  assert.strictEqual(count({ c1: call(), x1: changed() }, { ...marks('seen', 'x1'), items: [change('B', 'x1')] }), 0);
});
