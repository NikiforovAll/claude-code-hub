import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commentsIn, isToAnswer, splitByVault, threadsOf, waitingIn } from '../app/threads.mjs';
import { nameIn, pathIn, tidyPath, vaultId, vaultName } from '../app/vault-path.mjs';

const comment = (id, text) => ({ action: 'comment', data: { id, note: 'a.md', heading: 'H', quote: 'q', line: 3, comment: text } });
const result = (comment, state, more) => ({ input: 'result', state: 'open', data: { comment, state, text: 't' }, ...more });

test('each comment has the results of the agent and the answers to them', () => {
  const threads = threadsOf({
    pushes: [{ delivered: true, items: [comment('c1', 'one'), comment('c2', 'two'), comment('c3', 'three')] }, { delivered: true, items: [{ action: 'answer', request: 'r2', data: { comment: 'c2', text: 'yes' } }] }],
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

test('a comment belongs to the vault that its push names', () => {
  const vault = (path) => ({ action: 'vault', data: { path } });
  const threads = threadsOf({
    pushes: [{ items: [vault('C:\\notes\\one'), comment('c1', 'a'), comment('c2', 'b')] }, { items: [vault('C:\\notes\\two'), comment('c3', 'c')] }, { items: [comment('c4', 'd')] }],
    requests: { r1: result('c3', 'reply') },
  });
  const { here, elsewhere } = splitByVault(threads, 'c:/Notes/one/');
  assert.deepEqual([here.map((t) => t.id), elsewhere.map((t) => [t.id, t.state])], [['c1', 'c2', 'c4'], [['c3', 'reply']]]);
});

test('a vault has one spelling on Windows, and keeps its case elsewhere', () => {
  for (const same of ['C:\\Notes\\one', 'C:/Notes/one/', 'c:\\notes\\one\\']) assert.equal(vaultId(same), 'c:\\notes\\one', same);
  assert.notEqual(vaultId('/home/Notes'), vaultId('/home/notes'));
  assert.deepEqual(['/', 'C:/', '/a/', '\\\\wsl$\\u\\n\\', ''].map(tidyPath), ['/', 'C:\\', '/a', '\\\\wsl$\\u\\n', '']);
  assert.deepEqual(['/home/My notes/', 'C:/x/Größe', '/a\\b', '/'].map(vaultName), ['My notes', 'Größe', 'a\\b', '/']);
  assert.deepEqual([pathIn('C:\\v', 'a/b.md'), pathIn('/v', 'a/b.md')], ['C:\\v\\a\\b.md', '/v/a/b.md']);
  assert.deepEqual([nameIn('C:\\P q', 'c:/p Q/a/b'), nameIn('C:\\p', 'C:\\p2\\x'), nameIn('/h/p/', '/h/p/a'), nameIn('/h/p', '/h/P/a')], ['a/b', null, 'a', null]);
});

test('a resolved comment stays resolved after a later result, and a deleted one never comes back', () => {
  const pushes = [{ delivered: true, items: [comment('c1', 'a'), comment('c2', 'b')] }];
  const threads = threadsOf({ pushes, requests: { r1: result('c1', 'reply') }, data: { resolved: ['c1', 'old'] } });
  assert.deepEqual(threadsOf({ pushes, requests: { r1: result('c1', 'reply'), r2: result('gone', 'reply') }, data: { deleted: ['c1', 'gone'] } }).map((t) => t.id), ['c2']);
  assert.deepEqual(threads.map((t) => [t.id, t.resolved]), [['c1', true], ['c2', false]]);
  assert.deepEqual(commentsIn({ items: [{ action: 'vault', data: { path: 'x' } }, comment('c1', 'a'), { action: 'answer', request: 'r', data: { comment: 'c2', text: 't' } }] }), ['c1', 'c2']);
});

test('only a reply that the user has not answered or resolved waits for the user, on every note', () => {
  const on = (id, note) => ({ action: 'comment', data: { ...comment(id, 'x').data, note } });
  const pushes = [{ delivered: true, items: [on('c1', 'a.md'), on('c2', 'b.md'), on('c3', 'b.md'), on('c4', 'b.md')] }];
  const count = (requests, data) => threadsOf({ pushes, requests, data }).filter(isToAnswer).length;
  const replies = { r1: result('c1', 'reply'), r2: result('c2', 'reply'), r3: result('c3', 'done') };
  assert.equal(count({}), 0);
  assert.equal(count(replies), 2);
  const answer = { state: 'answered', response: { action: 'answer', data: { comment: 'c1', text: 'yes' } } };
  assert.equal(count({ ...replies, r1: result('c1', 'reply', answer) }), 1);
  assert.equal(count({ ...replies, r1: result('c1', 'reply', answer), r4: result('c1', 'reply') }), 2);
  assert.equal(count({ ...replies, r4: result('c1', 'done') }), 1);
  assert.equal(count(replies, { resolved: ['c2'] }), 1);
  assert.equal(count(replies, { resolved: [] }), 2);
});

test('unsent comments need the user too, and each comment counts once', () => {
  const answered = { state: 'answered', response: { action: 'answer', data: { comment: 'c3', text: 'yes' } } };
  const pushes = [{ delivered: true, items: ['c1', 'c2', 'c3', 'c4', 'c5'].map((id) => comment(id, 'x')) }];
  const requests = { r1: result('c1', 'reply'), r2: result('c2', 'done'), r3: result('c3', 'reply', answered), r5: result('c5', 'reply') };
  const count = (data) => waitingIn({ pushes, requests, data });
  assert.equal(count(null), 2);
  assert.equal(count({ drafts: ['new'] }), 3);
  assert.equal(count({ drafts: ['c1'] }), 2, 'an answer to a reply that counts');
  assert.equal(count({ drafts: ['c2'] }), 3, 'an answer to a done comment');
  assert.equal(count({ drafts: ['c3', 'c4'] }), 2, 'sent a moment ago');
  assert.equal(count({ drafts: ['c1', 'c5'], resolved: ['c1'], deleted: ['c5'] }), 0);
});

test('a comment waits until a session takes its push', () => {
  const answered = { state: 'answered', response: { action: 'answer', data: { comment: 'c2', text: 'yes' } } };
  const threads = threadsOf({
    pushes: [{ delivered: 'terminal', items: [comment('c1', 'a'), comment('c2', 'b')] }, { delivered: false, items: [comment('c3', 'c'), { action: 'answer', request: 'r2', data: { comment: 'c2', text: 'yes' } }] }, { items: [comment('c4', 'd')] }],
    requests: { r2: result('c2', 'reply', answered), r4: result('c4', 'done') },
  });
  assert.deepEqual(threads.map((t) => [t.id, t.state]), [['c1', 'sent'], ['c2', 'waiting'], ['c3', 'waiting'], ['c4', 'done']]);
});
