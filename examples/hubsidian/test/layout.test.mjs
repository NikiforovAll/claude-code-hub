import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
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
