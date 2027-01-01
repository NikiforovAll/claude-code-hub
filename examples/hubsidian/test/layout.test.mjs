import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { incomingOf, nextInLines } from '../app/map.mjs';
import { changedIn, createSeen, timeOf, whenText, withAll, withNote } from '../app/seen.mjs';
import { memoryOf, openedIn, read, rememberOpened, write } from '../app/storage.mjs';
import { createTrail } from '../app/trail.mjs';
import { notesIn, tagsOf, treeOf } from '../app/tree.mjs';
import { groupVaults } from '../app/vault-path.mjs';

const note = (path) => ({ path, name: path });
const shape = ({ name, notes, groups }) => [name, notes.map((n) => n.path), groups.map(shape)];

test('folders are nested in the order of the list, and a group from a property is not', () => {
  const { top, nodes, around } = treeOf([
    { name: '', notes: [note('index.md')] },
    { name: 'Specs/API/v2', notes: [note('Specs/API/v2/a.md')] },
    { name: 'CI/CD', notes: [note('b.md')] },
    { name: 'Specs', notes: [note('Specs/c.md'), note('d.md')] },
  ]);
  assert.deepEqual(shape(top), ['', ['index.md'], [['Specs', ['Specs/c.md', 'd.md'], [['API', [], [['v2', ['Specs/API/v2/a.md'], []]]]]], ['CI/CD', ['b.md'], []]]]);
  assert.deepEqual(notesIn(top).map((n) => n.path), ['index.md', 'Specs/c.md', 'd.md', 'Specs/API/v2/a.md', 'b.md']);
  assert.deepEqual(around.get('Specs/API/v2/a.md'), ['Specs', 'Specs/API', 'Specs/API/v2']);
  assert.deepEqual([around.get('index.md'), around.get('b.md'), nodes.get('Specs/API').depth], [[], ['CI/CD'], 2]);
});

test('tags are nested, and a note counts once for each', () => {
  const shape = (nodes) => nodes.map(({ path, count, inner }) => [path, count, ...shape(inner)]);
  assert.deepEqual(shape(tagsOf([{ tags: ['work/api', 'Work/ui', 'work'] }, { tags: ['WORK/API', 'b//c'] }, { tags: [] }])), [['b', 1, ['b/c', 1]], ['work', 2, ['work/api', 2], ['work/ui', 1]]]);
});

test('odd group names do not break the tree', () => {
  const names = ['/', '/a', 'a//b', 'x/'.repeat(5000)];
  const { around } = treeOf(names.map((name, i) => ({ name, notes: [note(`${i}.md`)] })));
  assert.equal(around.size, names.length);
});

test('the trail goes back and forward, and drops what was ahead after a new step', () => {
  const trail = createTrail();
  const all = () => true;
  assert.equal(trail.next(-1, all), null);
  for (const path of ['a', 'b', 'c']) trail.push(path);
  trail.go(trail.next(-1, all));
  assert.equal(trail.current.path, 'b');
  assert.equal(trail.next(1, all).path, 'c');
  trail.push('d');
  assert.equal(trail.next(1, all), null);
  assert.equal(trail.next(-1, (path) => path !== 'b').path, 'a');
  const again = createTrail(JSON.parse(JSON.stringify(trail)));
  assert.deepEqual([again.current.path, again.next(-1, all).path], ['d', 'b']);
  for (let i = 0; i < 150; i++) again.push(`n${i}`);
  assert.equal(again.toJSON().list.length, 100);
  assert.equal(again.current.path, 'n149');
});

test('a walk is one step of the trail, until the user opens a note in another way', () => {
  const trail = createTrail();
  const all = () => true;
  const paths = () => trail.toJSON().list.map(({ path }) => path);
  trail.push('start');
  for (const path of ['a', 'b', 'c']) trail.walk(path);
  assert.deepEqual([paths(), trail.next(-1, all).path], [['start', 'c'], 'start']);
  trail.push('link');
  for (const path of ['d', 'e']) trail.walk(path);
  assert.deepEqual(paths(), ['start', 'c', 'link', 'e']);

  trail.go(trail.next(-1, all));
  trail.go(trail.next(1, all));
  trail.walk('f');
  assert.deepEqual(paths(), ['start', 'c', 'link', 'e', 'f']);

  trail.walk('e');
  assert.deepEqual([paths(), trail.current.path, trail.next(1, all)], [['start', 'c', 'link', 'e'], 'e', null]);
});

function fakeStorage(full = false) {
  const store = {};
  Object.defineProperties(store, {
    getItem: { value: (k) => store[k] ?? null },
    setItem: {
      value: (k, v) => {
        if (full) throw new Error('full');
        store[k] = v;
      },
    },
    removeItem: { value: (k) => delete store[k] },
  });
  return store;
}
const useStorage = (get) => Object.defineProperty(globalThis, 'localStorage', { configurable: true, get });
beforeEach(() => useStorage(() => undefined));

test('the page remembers 50 vaults, and forgets the oldest', (t) => {
  const store = fakeStorage();
  useStorage(() => store);
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  for (let i = 0; i < 52; i++) {
    t.mock.timers.tick(1);
    memoryOf(`v${i}`).change({ note: 'a.md' });
    if (i === 40) memoryOf('v0').change({ list: false });
  }
  assert.equal(Object.keys(store).length, 50);
  assert.deepEqual(memoryOf('v0').read(), { note: 'a.md', list: false, at: 1041 });
  assert.deepEqual([memoryOf('v1').read(), memoryOf('v2').read(), memoryOf('v3').read().note], [{}, {}, 'a.md']);
});

test('a project remembers its own vaults, the newest first', () => {
  const store = fakeStorage();
  useStorage(() => store);
  for (const name of ['C:\\a', 'C:\\b', 'c:/A/']) rememberOpened('C:\\p', name);
  assert.deepEqual(openedIn('c:/P/'), ['c:/A/', 'C:\\b']);
  assert.deepEqual([openedIn('C:\\q'), openedIn('')], [[], []]);
  rememberOpened('', 'C:\\a');
  for (let i = 0; i < 12; i++) rememberOpened('C:\\p', `C:\\v${i}`);
  assert.deepEqual([openedIn('C:\\p').length, openedIn('C:\\p')[0], Object.keys(store).length], [10, 'C:\\v11', 1]);
});

test('the list of vaults has each one once, and that of the project in no other group', () => {
  const found = [{ path: 'C:\\p\\a', inside: 'a' }, { path: 'C:\\p\\b', inside: 'b' }];
  const opened = ['c:/p/B/', 'C:\\x', 'C:\\y', 'C:\\z'];
  const groups = (shared) => {
    const { found: f, opened: o } = groupVaults({ found, opened, shared, max: 2 });
    return [f.map(({ inside }) => inside), o];
  };
  assert.deepEqual(groups(''), [['a', 'b'], ['C:\\x', 'C:\\y']]);
  assert.deepEqual(groups('c:/P/a/'), [['b'], ['C:\\x', 'C:\\y']]);
  assert.deepEqual(groups('c:/x'), [['a', 'b'], ['C:\\y', 'C:\\z']]);
});

test('storage that is full or off does not throw', () => {
  const store = fakeStorage(true);
  useStorage(() => store);
  memoryOf('v').change({ note: 'a.md' });
  assert.deepEqual(memoryOf('v').read(), {});
  useStorage(() => {
    throw new Error('off');
  });
  memoryOf('v').change({ note: 'a.md' });
  assert.deepEqual([memoryOf('v').read(), read('localStorage', 'x'), write('localStorage', 'x', 1)], [{}, null, false]);
});

test('a note counts as changed until the user sees it', () => {
  const notes = [{ path: 'a', time: 5 }, { path: 'b', time: 15 }, { path: 'c', time: 25 }];
  const names = (state, list = notes) => changedIn(state, list).map((n) => n.path);
  const start = { since: 10, seen: {} };
  assert.deepEqual(names(start), ['c', 'b']);
  const one = withNote(start, notes[2]);
  assert.deepEqual([names(one), names(one, [{ path: 'c', time: 26 }])], [['b'], ['c']]);
  assert.deepEqual(names(withAll(one, notes, 30)), []);
  const future = withAll(start, [...notes, { path: 'd', time: 1e9 }], 30);
  assert.deepEqual([names(future, [...notes, { path: 'd', time: 1e9 }, { path: 'e', time: 31 }]), future.seen], [['e'], { d: 1e9 }]);
  assert.equal(timeOf({ mtime: 1, ctime: 2 }), 2);
});

test('what the user saw is kept for each vault, without the notes that are gone', () => {
  const store = fakeStorage();
  useStorage(() => store);
  const seen = createSeen('v');
  const later = { path: 'a.md', time: Date.now() + 1000 };
  assert.deepEqual(seen.changed([{ path: 'a.md', time: Date.now() - 1000 }]), []);
  assert.deepEqual(seen.changed([later]), [later]);
  seen.see(later);
  seen.see({ path: 'b.md', time: later.time });
  assert.deepEqual([createSeen('v').changed([later]), createSeen('w').changed([later])], [[], [later]]);
  seen.keepOnly(new Set(['b.md']));
  assert.deepEqual(createSeen('v').changed([later]), [later]);
});

test('a time of today is a time, and an older one is a date', () => {
  const now = new Date(2030, 4, 20, 15, 0).getTime();
  assert.match(whenText(new Date(2030, 4, 20, 9, 5).getTime(), now), /9:05/);
  assert.match(whenText(new Date(2030, 4, 19, 9, 5).getTime(), now), /19/);
  assert.match(whenText(new Date(2029, 4, 19, 9, 5).getTime(), now), /2029/);
});

test('the links to a note come from the links of the others', () => {
  const incoming = incomingOf([{ path: 'a', links: ['b', 'c'] }, { path: 'b', links: ['c'] }]);
  assert.deepEqual([...incoming], [['b', ['a']], ['c', ['a', 'b']]]);
});

test('the arrows go to the nearest item of the next line', () => {
  const box = (line, left, right) => ({ top: line * 30, bottom: line * 30 + 24, left, right });
  const boxes = [box(0, 0, 300), box(1, 0, 50), box(1, 60, 200), box(2, 0, 20), box(2, 30, 90), box(2, 100, 250)];
  const next = (key, at) => nextInLines(key, boxes.length, at, (i) => boxes[i]);
  assert.deepEqual([next('ArrowDown', 0), next('ArrowDown', 2), next('ArrowUp', 5), next('ArrowUp', 1), next('ArrowDown', 4)], [2, 5, 2, 0, 4]);
  assert.deepEqual([next('ArrowRight', 1), next('ArrowLeft', 1), next('ArrowDown', -1), next('a', 1)], [2, 0, 0, undefined]);
});
