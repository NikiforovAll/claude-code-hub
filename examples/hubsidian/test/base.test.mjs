import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runBase } from '../plugin/plugins/hubsidian/lib/base.mjs';
import { parseNote } from '../plugin/plugins/hubsidian/lib/note.mjs';
import { groupKey } from '../plugin/plugins/hubsidian/lib/values.mjs';
import { createIndex } from '../plugin/plugins/hubsidian/lib/vault.mjs';

const NOW = new Date('2026-03-10T12:00').getTime();
const FILES = {
  'Books/Dune.md': '---\nstatus: done\nrating: 9\ndue: 2026-03-01\nauthor: "[[Frank]]"\ntags: [book, genre/sci-fi]\nread: true\n---\n[[Emma]] ![[cover.png]]',
  'Books/Emma.md': '---\nstatus: open\nrating: 10\ndue: 2026-03-20\nauthor: "[[People/Frank|F.]]"\ntags: book\n---\n#classic',
  'Books/Old/Iliad.md': '---\nStatus: Open\nrating: "7"\ntags: [book]\ntopics: [war, Greece]\n---\n',
  'People/Frank.md': '---\nborn: 1920-10-08T10:00\n---\n[[Nobody]]',
  'cover.png': null,
  'all.base': null,
};
const index = createIndex();
index.setFiles(Object.keys(FILES));
for (const [path, text] of Object.entries(FILES)) index.set(path, text === null ? null : { ...parseNote(path, text), error: null, text, size: text.length, ctime: NOW - 86_400_000, mtime: NOW - 3_600_000 });
index.stats.set('cover.png', { size: 5000, ctime: NOW, mtime: NOW });
index.stats.set('all.base', { size: 1, ctime: NOW, mtime: NOW });

const run = (text, options) => runBase(index, text, { now: NOW, from: 'all.base', ...options });
const names = ({ rows, error }) => error ?? rows.map(({ path }) => path.replace(/^.*\/|\.md$/g, ''));
const filter = (text, options) => names(run(`filters: ${JSON.stringify(text)}`, options));

test('a base without filters has every file, by name', () => {
  assert.deepEqual(names(run('')), ['all.base', 'cover.png', 'Dune', 'Emma', 'Frank', 'Iliad']);
  assert.deepEqual(names(run('# only a comment')).length, 6);
  assert.deepEqual(run('').columns, [{ id: 'file.name', name: 'File name' }]);
  assert.deepEqual(run('').rows[1].cells, [{ path: 'cover.png' }]);
});

test('filters join with and, or and not, and those of the view count too', () => {
  const text = 'filters:\n  and:\n    - file.hasTag("book")\n    - or: [rating > 9, status == "done"]\n    - not: [file.inFolder("People"), status == "x"]\nviews:\n  - {type: table, name: All}\n  - {type: table, name: Good, filters: rating >= 10}';
  assert.deepEqual(names(run(text)), ['Dune', 'Emma']);
  assert.deepEqual(names(run(text, { view: 'good' })), ['Emma']);
  assert.deepEqual(run(text).views, ['All', 'Good']);
  assert.match(run(text, { view: 'nope' }).error, /no view “nope”/);
});

test('the operators and functions of a filter', () => {
  const cases = {
    'file.hasTag("genre")': ['Dune'],
    'file.hasTag("classic", "none")': ['Emma'],
    'tags.contains("book") && !file.tags.contains("#classic")': ['Dune', 'Iliad'],
    'file.inFolder("books/old")': ['Iliad'],
    'file.folder == "Books"': ['Dune', 'Emma'],
    'file.ext == "png"': ['cover.png'],
    'file.ext != "md" && file.size > 100': ['cover.png'],
    'file.hasLink("Emma")': ['Dune'],
    'file.hasLink("nobody")': ['Frank'],
    'file.hasProperty("status")': ['Dune', 'Emma', 'Iliad'],
    'note["status"].lower() == "open"': ['Emma', 'Iliad'],
    'author == link("Frank")': ['Dune', 'Emma'],
    'author == file("People/Frank")': ['Dune', 'Emma'],
    'file.backlinks.contains(file("Dune"))': ['cover.png', 'Emma', 'Frank'],
    'file.embeds.length > 0': ['Dune'],
    'due < today()': ['Dune'],
    'due > now() && due <= now() + "2w"': ['Emma'],
    'due + "1M" == date("2026-04-01")': ['Dune'],
    '(date("2026-03-21") - due).days == 1': ['Emma'],
    'due.year == 2026 && due.day == 1': ['Dune'],
    'file.mtime > now() - "2 hours" && file.ext == "md"': ['Dune', 'Emma', 'Frank', 'Iliad'],
    'rating * 2 + 1 == 19': ['Dune'],
    'number(rating) == 7': ['Iliad'],
    'rating': ['Dune', 'Emma', 'Iliad'],
    'due < today() - "1w" && -1 < 0 && !false && [1, 2].contains(2)': ['Dune'],
    'due < date("2026-03-10") + ("9" + "999999y")': [],
    'author == "[[Frank#Life]]" && file.hasLink("[[Frank#Life|x]]")': ['Dune'],
    'read == true': ['Dune'],
    'topics.containsAny("Greece", "x") && topics.containsAll("war")': ['Iliad'],
    'topics[0] == "war"': ['Iliad'],
    'if(rating > 9, true, status == "done")': ['Dune', 'Emma'],
    "file.basename.startsWith('Du') || file.name.endsWith(\"mma.md\")": ['Dune', 'Emma'],
    'file.path.contains("Old/")': ['Iliad'],
    'constructor || toString || __proto__ || file.properties.constructor': [],
  };
  for (const [text, wanted] of Object.entries(cases)) assert.deepEqual(filter(text), wanted, text);
});

test('`this` is the note that shows the base', () => {
  assert.deepEqual(filter('file.hasLink(this.file)', { from: 'Books/Emma.md' }), ['Dune']);
  assert.deepEqual(filter('file.folder == this.file.folder && rating > this.rating', { from: 'Books/Dune.md' }), ['Emma']);
});

test('sorts by the type of the value, with empty values last', () => {
  const sorted = (property, direction) => names(run(`filters: file.ext == "md"\nviews: [{type: table, sort: [{property: ${property}, direction: ${direction}}]}]`));
  assert.deepEqual(sorted('due', 'ASC'), ['Dune', 'Emma', 'Frank', 'Iliad']);
  assert.deepEqual(sorted('due', 'DESC'), ['Emma', 'Dune', 'Frank', 'Iliad']);
  assert.deepEqual(sorted('note.rating', 'ASC').slice(0, 2), ['Dune', 'Emma']);
  const table = run('filters: file.hasTag("book")\nviews: [{type: table, order: [rating, file.name], limit: 2, sort: [{property: file.name}]}]', { sort: { id: 'note.rating', isDown: true } });
  assert.deepEqual([names(table), table.total, table.sort], [['Emma', 'Dune'], 2, { id: 'note.rating', isDown: true }]);
});

test('columns have the names and the values of the base', () => {
  const table = run('filters: status == "done"\nproperties: {note.status: {displayName: State}, due: {displayName: Until}}\nviews: [{type: table, order: [file.name, status, due, author, file.tags, file.mtime, file.size, missing]}]');
  assert.deepEqual(table.columns.map((c) => c.name), ['File name', 'State', 'Until', 'author', 'Tags', 'Modified', 'Size', 'missing']);
  assert.deepEqual(table.rows[0].cells.slice(1, 6), ['done', '2026-03-01', '[[Frank]]', [{ tag: 'book' }, { tag: 'genre/sci-fi' }], '2026-03-10T11:00:00']);
  assert.equal(table.rows[0].cells.at(-1), null);
});

test('what is not supported gives a message, not a wrong table', () => {
  assert.match(run('views: [{type: cards}]').error, /type “cards”/);
  assert.match(run('views: [{type: table, order: [file.name, file.nope]}]').notices[0], /know them yet: file\.nope/);
  assert.match(filter('formula.price > 5'), /formulas/);
  assert.match(filter('file.name.matches(/a/)'), /regular expressions/);
  assert.match(filter('tags.filter(value == "a").length'), /does not know “filter\(\)”/);
  assert.match(filter('file.sise > 1'), /“file\.sise”/);
  for (const bad of ['rating >', '(rating', 'rating rating', '"open', 'a..b', 'x = 1', ')']) assert.match(filter(bad), /cannot run the filter/, bad);
  assert.match(names(run('filters: {xor: [rating]}')), /“and”, “or” and “not”/);
  assert.match(run('a: [').error, /has an error/);
  assert.match(run('- a').error, /name: value/);
  assert.match(run('views: [{type: table, limit: 2, sort: [{property: formula.x}]}]').error, /first 2 files/);
  const table = run('views: [{type: table, order: [file.name, formula.x], sort: [{property: formula.x}], groupBy: {property: status}, summaries: {status: Filled}}]');
  assert.deepEqual([table.columns.length, table.notices.length, table.error], [1, 3, undefined]);
  assert.match(run('views: [{type: table, groupBy: {property: formula.x}}]').notices[0], /Not grouped by “formula\.x”/);
  assert.match(run('views: [{type: table, groupBy: {property: formula.x}, groupOrder: [a]}]').error, /some groups of “formula\.x”/);
});

test('groups the rows by a property, with the empty value last', () => {
  const grouped = (view, options) => {
    const table = run(`filters: file.ext == "md"\nviews: [{type: table, ${view}}]`, options);
    let at = 0;
    return table.groups.map(({ value, total }) => [value, total, ...names({ rows: table.rows.slice(at, (at += total)) })]);
  };
  assert.deepEqual(grouped('groupBy: {property: status, direction: ASC}'), [['done', 1, 'Dune'], ['open', 1, 'Emma'], ['Open', 1, 'Iliad'], [null, 1, 'Frank']]);
  assert.deepEqual(grouped('groupBy: {property: note.rating, direction: DESC}').map(([value]) => value), ['7', 10, 9, null]);
  assert.deepEqual(grouped('groupBy: {property: author}, sort: [{property: rating, direction: DESC}]'), [['[[Frank]]', 2, 'Emma', 'Dune'], [null, 2, 'Iliad', 'Frank']]);
  assert.deepEqual(grouped('groupBy: {property: author}', { sort: { id: 'file.name', isDown: true } }), [['[[Frank]]', 2, 'Emma', 'Dune'], [null, 2, 'Iliad', 'Frank']]);
  assert.deepEqual(grouped('groupBy: {property: author}', { max: 3 }), [['[[Frank]]', 2, 'Dune', 'Emma'], [null, 2, 'Frank']]);
  assert.deepEqual(grouped('groupBy: {property: author}', { max: 2 }), [['[[Frank]]', 2, 'Dune', 'Emma']]);
  assert.deepEqual(grouped('groupBy: {property: status}, groupOrder: [open, null, gone, done]'), [['open', 1, 'Emma'], [null, 1, 'Frank'], ['done', 1, 'Dune']]);
  assert.deepEqual(grouped('limit: 1, groupBy: {property: status}, groupOrder: [open, done]'), [['done', 1, 'Dune']]);
  assert.deepEqual(grouped('groupBy: {property: status}, groupOrder: []'), []);
  assert.equal(run('views: [{type: table, groupBy: {property: due}}]\nproperties: {due: {displayName: Until}}').groupedBy, 'Until');
  assert.equal(run('').groups, undefined);
  const nested = Array.from({ length: 200 }).reduce((list) => [list], ['x']);
  assert.equal(groupKey(nested).length < 1000, true);
});

test('hostile bases end in time', () => {
  const big = createIndex();
  const paths = Array.from({ length: 3000 }, (_, i) => `${i}.md`);
  big.setFiles(paths);
  for (const path of paths) big.set(path, { ...parseNote(path, `---\nl: [${'a,'.repeat(200)}]\n---\n`), props: { l: Array(200).fill('a'), t: 'x'.repeat(100_000) }, error: null, text: '' });
  const start = performance.now();
  assert.match(runBase(big, `filters: '${Array(80).fill('l.contains(l.join(t))').join(' || ')}'`).error, /too (long|much)/);
  assert.match(runBase(big, `filters: '${Array(100).fill('l == l').join(' && ')} && l.containsAll(${Array(100).fill('"b" + t').join()})'`).error ?? 'too long', /too long/);
  assert.match(runBase(big, `filters: '${'('.repeat(900)}1${')'.repeat(900)}'`).error, /levels/);
  assert.match(runBase(big, `filters: '${'!'.repeat(1500)}1'`).error, /levels/);
  assert.match(runBase(big, `filters: '${'a+'.repeat(3000)}1'`).error, /longer/);
  assert.match(runBase(big, `filters: ${'{and: ['.repeat(90)}a${']}'.repeat(90)}`).error, /too many filters|error/);
  assert.ok(performance.now() - start < 6000, `${performance.now() - start} ms`);
});
