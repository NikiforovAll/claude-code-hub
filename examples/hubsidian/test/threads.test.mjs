import assert from 'node:assert/strict';
import { test } from 'node:test';
import { threadsOf } from '../app/threads.mjs';

const comment = (id, text) => ({ action: 'comment', data: { id, note: 'a.md', heading: 'H', quote: 'q', line: 3, comment: text } });
const result = (comment, state, more) => ({ input: 'result', state: 'open', data: { comment, state, text: 't' }, ...more });

test('each comment has the results of the agent and the answers to them', () => {
  const threads = threadsOf({
    pushes: [{ items: [comment('c1', 'one'), comment('c2', 'two'), comment('c3', 'three')] }, { items: [{ action: 'answer', request: 'r2', data: { comment: 'c2', text: 'yes' } }] }],
    requests: {
      r1: result('c1', 'done'),
      r2: result('c2', 'reply', { state: 'answered', response: { action: 'answer', data: { comment: 'c2', text: 'yes' } } }),
      r3: result('c1', 'reply', { state: 'withdrawn' }),
      r4: result('unknown', 'reply'),
    },
  });
  assert.deepEqual(threads.map((t) => [t.id, t.state, t.request ?? null, t.entries.length]), [['c1', 'done', 'r1', 2], ['c2', 'sent', null, 3], ['c3', 'sent', null, 1], ['unknown', 'reply', 'r4', 1]]);
  assert.deepEqual([threads[0].note, threads[0].line], ['a.md', 3]);
});
