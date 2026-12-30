import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileIn, isNetwork } from '../plugin/plugins/hubsidian/lib/files.mjs';
import { createResolver, findHeading, splitWikilink } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { decode, parseNote } from '../plugin/plugins/hubsidian/lib/note.mjs';
import { mentionsOf } from '../plugin/plugins/hubsidian/lib/mentions.mjs';
import { looseMatch, unknownIn } from '../plugin/plugins/hubsidian/lib/query.mjs';
import { search } from '../plugin/plugins/hubsidian/lib/search.mjs';
import { createIndex } from '../plugin/plugins/hubsidian/lib/vault.mjs';

function vault(files) {
  const index = createIndex();
  index.setFiles(Object.keys(files));
  for (const [path, text] of Object.entries(files)) index.set(path, path.endsWith('.md') ? { ...parseNote(path, text), error: null, text } : null);
  return index;
}
const linksOf = (text) => parseNote('a.md', text).links.map((l) => `${l.line}:${l.path}#${l.sub}|${l.text}`);

test('a link finds a note without its folder and ignores case', () => {
  const resolve = createResolver(['Notes/Release Plan.md', 'img/Shot.PNG', 'Ünïcode 🎉.md', 'v1.2.md']);
  assert.equal(resolve('release plan'), 'Notes/Release Plan.md');
  assert.equal(resolve('RELEASE PLAN.md'), 'Notes/Release Plan.md');
  assert.equal(resolve('notes/release plan'), 'Notes/Release Plan.md');
  assert.equal(resolve('shot.png'), 'img/Shot.PNG');
  assert.equal(resolve('shot'), null);
  assert.equal(resolve('ünïcode 🎉'.normalize('NFD')), 'Ünïcode 🎉.md');
  assert.equal(resolve('v1.2'), 'v1.2.md');
  assert.equal(resolve('', 'v1.2.md'), 'v1.2.md');
});

test('of two notes with one name, an exact path wins, then the same folder, then the shorter path', () => {
  const resolve = createResolver(['deep/er/Plan.md', 'b/Plan.md', 'a/Plan.md', 'a/x.md']);
  assert.equal(resolve('Plan', 'a/x.md'), 'a/Plan.md');
  assert.equal(resolve('Plan', 'deep/x.md'), 'deep/er/Plan.md');
  assert.equal(resolve('Plan', 'x.md'), 'a/Plan.md');
  assert.equal(resolve('er/Plan', 'a/x.md'), 'deep/er/Plan.md');
  assert.equal(resolve('/Plan', 'a/x.md'), null);
  assert.equal(resolve('../b/Plan', 'a/x.md'), 'b/Plan.md');
  assert.equal(resolve('../../Plan', 'a/x.md'), null);
});

test('a wikilink has a path, a heading and a text', () => {
  assert.deepEqual(splitWikilink('a b#H 1#H 2|text'), { path: 'a b', sub: 'H 1#H 2', text: 'text' });
  assert.deepEqual(splitWikilink('a\\|text'), { path: 'a', sub: '', text: 'text' });
});

test('a heading is found by its text, without its marks, and below another heading', () => {
  const { headings } = parseNote('a.md', '# One\n## Same\n# Two\n## Same\n### *Why* `x`: now?\n');
  assert.equal(findHeading(headings, 'two#same').line, 4);
  assert.equal(findHeading(headings, 'why x now').line, 5);
  assert.equal(findHeading(headings, 'One#Why x now'), null);
});

test('links in code, comments and math do not count', () => {
  const text = ['[[a]] `[[no]]` [[b|`code`]]', '```', '[[no]]', '```', '%%', '[[no]]', '%% [[c]]', '<!-- [[no]] -->', '$$[[no]]$$', '', '    [[no]]', '', '- x', '', '    [[d]]'].join('\n');
  assert.deepEqual(linksOf(text), ['1:a#|', '1:b#|`code`', '7:c#|', '15:d#|']);
});

test('Markdown links, embeds and definitions are links too, and addresses are not', () => {
  assert.deepEqual(linksOf('[x](a%20b.md#H) ![](<c d.png>) [y](https://a.b) [z](mailto:a@b.c)\n\n[r]: e.md'), ['1:a b.md#H|x', '1:c d.png#|', '3:e.md#|']);
});

test('properties keep their types, and lines count from the top of the file', () => {
  const note = parseNote('n.md', '---\ndescription: "a: b"\ntags: [One, two/three]\ncreated: 2026-01-02\nup: "[[Other]]"\nn: 3\nok: true\n---\n# H\ntext #two/Three #1984 #y1984 a#b\n');
  assert.equal(note.props.created, '2026-01-02');
  assert.equal(note.props.n, 3);
  assert.equal(note.props.ok, true);
  assert.deepEqual(note.tags, ['One', 'two/three', 'y1984']);
  assert.deepEqual(note.headings, [{ level: 1, text: 'H', line: 9 }]);
  assert.deepEqual([note.links[0].path, note.links[0].line], ['Other', 5]);
});

test('every type of property, as YAML or as JSON', () => {
  const { props } = parseNote('n.md', '---\ntitle: A New Hope\nlink: "[[Episode IV]]"\ncast:\n  - Mark\n  - "[[Two]]"\nyear: 1977\npie: 3.14\nreply: false\nlast:\ndate: 2020-08-21\ntime: 2020-08-21T10:30:00\n---\n');
  assert.deepEqual(props, { title: 'A New Hope', link: '[[Episode IV]]', cast: ['Mark', '[[Two]]'], year: 1977, pie: 3.14, reply: false, last: null, date: '2020-08-21', time: '2020-08-21T10:30:00' });
  assert.deepEqual(parseNote('n.md', '---\n{\n  "tags": ["journal"],\n  "publish": false\n}\n---\n').props, { tags: ['journal'], publish: false });
  assert.deepEqual(parseNote('n.md', '---\naliases: [AI, "A, B"]\n---\n').aliases, ['AI', 'A, B']);
  assert.deepEqual(parseNote('n.md', '---\naliases: File formats\ntext: "#no"\n---\n#Tag #TAG #a_b-c/d #🎉').tags, ['Tag', 'a_b-c/d', '🎉']);
});

test('an alias finds its note in the search, and is not the name of a note in a link', () => {
  const index = vault({ 'Artificial Intelligence.md': '---\naliases: [AI]\n---\nx', 'b.md': 'AI [[AI]] [[Artificial Intelligence|AI]]' });
  assert.deepEqual(search(index.notes.values(), 'ai').results.map((r) => [r.path, r.text]), [['Artificial Intelligence.md', 'AI'], ['b.md', 'AI [[AI]] [[Artificial Intelligence|AI]]']]);
  assert.deepEqual(index.outgoing('b.md').map((l) => l.to), [null, 'Artificial Intelligence.md']);
});

test('bad properties give a message and keep the text', () => {
  const note = parseNote('n.md', '---\na: [1\n---\nbody [[x]]');
  assert.ok(note.propsError);
  assert.equal(note.links[0].line, 4);
  for (const text of ['---\n- a\n---\nx', '---\nx', '---\n---\n', '', '---\n!!js/function "x": 1\n---\n']) assert.doesNotThrow(() => parseNote('n.md', text));
});

test('CRLF, a BOM and UTF-16 are read, and a binary file is not', () => {
  assert.equal(decode(Buffer.from('\ufeff---\r\na: 1\r\n')), '---\na: 1\n');
  assert.equal(decode(Buffer.from('\ufeffhé', 'utf16le')), 'hé');
  assert.equal(decode(Buffer.from([1, 0, 2, 0])), null);
});

test('the list follows the index, then the names', () => {
  const index = vault({
    'index.md': '[[Zeta]] [[Beta]] [[in Work]]',
    'Alpha.md': '---\ngroup: Later\n---\n',
    'Beta.md': '---\ngroup: Later\n---\n',
    'Zeta.md': '',
    'Note 10.md': '',
    'Note 2.md': '',
    'folder/in Work.md': '---\ntitle: Shown as a property\n---\n',
  });
  assert.deepEqual(
    index.ordered().map((g) => [g.name, ...g.notes.map((n) => n.name)]),
    [['', 'index', 'Zeta', 'Note 2', 'Note 10'], ['Later', 'Beta', 'Alpha'], ['folder', 'in Work']],
  );
  assert.equal(vault({ 'project.md': '' }).indexPath(), 'project.md');
});

test('backlinks have the line, and follow a change', () => {
  const index = vault({ 'a.md': 'x\n[[b]] and [[b#H]]', 'b.md': '[[b]]' });
  assert.deepEqual(index.backlinks('b.md').map((l) => [l.from, l.line]), [['a.md', 2], ['a.md', 2]]);
  index.set('a.md', { ...parseNote('a.md', '[[c]]'), text: '' });
  assert.deepEqual(index.backlinks('b.md'), []);
  assert.equal(index.outgoing('a.md')[0].to, null);
  index.set('c.md', { ...parseNote('c.md', ''), text: '' });
  assert.equal(index.backlinks('c.md').length, 1);
  index.remove('c.md');
  assert.deepEqual(index.backlinks('c.md'), []);
});

test('check finds broken links, headings and blocks', () => {
  const index = vault({ 'index.md': '---\ndescription: d\n---\n[[a#No]] [[a#^no]] [[gone]] [[a#Yes]] [[a#^id]] ![[p.png]]', 'a.md': '# Yes\ntext ^id', 'p.png': '', 'alone.md': '' });
  const faults = index.check().map((f) => `${f.kind} ${f.path}:${f.line}`);
  assert.deepEqual(faults.filter((f) => f.startsWith('broken')), Array(3).fill('broken index.md:4'));
  assert.deepEqual(faults.filter((f) => !f.startsWith('broken')), ['orphan alone.md:1', 'description alone.md:1', 'description a.md:1'].sort((a, b) => faults.indexOf(a) - faults.indexOf(b)));
});

test('search operators', () => {
  const note = (path, text) => ({ ...parseNote(path, text), text });
  const notes = new Map([
    note('Daily notes.md', '---\nstatus: Draft\npriority: 1\n---\nThe release\nplan is late.'),
    note('work/Plan.md', '---\nstatus: done\npriority: 10\ntags: [work/api]\nMy Key: a b\n---\nA plan for release.'),
    note('work/Handnote.md', "It didn't work [x] #working path: none"),
  ].map((n) => [n.path, n]));
  const names = (q) => search(notes.values(), q).results.map((r) => r.name);
  assert.deepEqual(names('"release plan"'), ['Daily notes']);
  assert.deepEqual(names('"release pl'), ['Daily notes']);
  assert.deepEqual(names('release -late'), ['Plan']);
  assert.deepEqual(names('-"release plan" -tag:work'), ['Handnote']);
  assert.deepEqual([names('tag:#Work'), names('tag:work/'), names('tag:wor')], [['Plan'], ['Plan'], []]);
  assert.deepEqual([names('path:work -tag:work'), names('path:"daily n"')], [['Handnote'], ['Daily notes']]);
  assert.deepEqual([names('[status:draft]'), names('[STATUS: "Draft"]'), names('[status:dr'), names('-[status:draft] release')], [['Daily notes'], ['Daily notes'], ['Daily notes'], ['Plan']]);
  assert.deepEqual([names('[priority:1]'), names('[my key:b]'), names('[none:b]')], [['Daily notes'], ['Plan'], []]);
  assert.equal(search(notes.values(), '[status:draft]').results[0].text, 'status: Draft');
  assert.deepEqual([names('[x]'), names('file:x')], [['Handnote'], []]);
  for (const q of ['tag:', 'path:""', '-', '""', '[status:]', '[status:']) assert.equal(search(notes.values(), q).total, 0, q);
});

test('search by name: the same, then its start, then inside, then loose, then the text', () => {
  const names = ['Annual plan', 'Plan', 'Planning', 'Pilot landing', 'Other'];
  const notes = new Map(names.map((name) => [`${name}.md`, { ...parseNote(`${name}.md`, name === 'Other' ? 'The plan' : ''), text: name === 'Other' ? 'The plan' : '' }]));
  assert.deepEqual(search(notes.values(), 'plan').results.map((r) => [r.name, r.byName, r.loose]), [['Plan', true, false], ['Planning', true, false], ['Annual plan', true, false], ['Pilot landing', true, true], ['Other', false, false]]);
  assert.deepEqual(search(notes.values(), 'plan -path:pilot tag:none').results, []);
});

test('a loose match starts words or goes on in them', () => {
  assert.deepEqual([looseMatch('Daily notes', 'dn'), looseMatch('Daily notes', 'DaiNo'), looseMatch('🎉 fooBar-9', 'fb9')], [[0, 6], [0, 1, 2, 6, 7], [2, 5, 9]]);
  assert.deepEqual([looseMatch('London', 'dn'), looseMatch('Daily notes', 'd'), looseMatch('Daily notes', 'dny')], [null, null, null]);
  assert.equal(looseMatch(`b${' a'.repeat(99)}`, `${'a'.repeat(58)}b`), null);
  assert.equal(looseMatch('a '.repeat(200), 'aa'), null);
});

test('mentions are whole words of the text, outside links, tags and code', () => {
  const index = vault({
    'Plan.md': '---\naliases: [Road map, X]\n---\nThe plan itself',
    'a.md': '---\ntitle: plan\n---\nOur PLAN and the plan.\n[[Plan]] and [the plan](Plan.md) [plan](<Plan.md>) [plan](https://x.y)\n[plan]: Plan.md\n```\nplan\n```\nplans, #plan, `plan`, https://x.y/plan\nThe road  map, X',
    'b.md': 'Nothing',
  });
  assert.deepEqual(mentionsOf(index.notes, 'Plan.md'), { total: 2, results: [{ path: 'a.md', name: 'a', line: 4, text: 'Our PLAN and the plan.' }, { path: 'a.md', name: 'a', line: 11, text: 'The road  map, X' }] });
  assert.deepEqual(mentionsOf(index.notes, 'gone.md'), { total: 0, results: [] });
});

test('a query block knows the operators of the search box, and names the others', () => {
  for (const q of ['plan', '"a OR (b)" -c', 'tag:#work -path:"a (b)"', '[status:done]', 'ORDER and/or 1/2/3', '-[a:b]', 'http://x.y/z']) assert.equal(unknownIn(q), '', q);
  for (const [q, unknown] of [['a OR b', 'OR'], ['(a b)', '('], ['-(a)', '('], ['/^a b/', '/^a b/'], ['path:/x/', '/x/'], ['line:(a b)', 'line:'], ['-file:a', 'file:'], ['[status]', '[status]'], ['[n:>5]', '[n:>'], ['task-todo:x', 'task-todo:']]) assert.equal(unknownIn(q), unknown, q);
  const { notes } = vault({ 'z.md': 'dn', 'Daily notes.md': 'x', 'dn b.md': '', 'c.md': 'dn' });
  assert.deepEqual(search(notes.values(), 'dn', { isBlock: true }).results.map((r) => r.name), ['c', 'dn b', 'z']);
});

test('search needs every word, in the name or the text, and shows the line', () => {
  const { notes } = vault({ 'Plan.md': '---\nx: 1\n---\nfirst\nShip (it) now', 'Ship.md': 'plan', 'c.md': 'ship' });
  assert.deepEqual(search(notes.values(), 'plan ship').results.map((r) => [r.path, r.line]), [['Plan.md', 5], ['Ship.md', 1]]);
  assert.equal(search(notes.values(), '(IT)').results[0].text, 'Ship (it) now');
  assert.equal(search(notes.values(), '  ').total, 0);
});

test('hostile text is read in time that grows with its size', () => {
  const start = performance.now();
  for (const part of ['[[', '[a](', '<!--', '<!-- -->', '%%', '`a``', '*a[b', '$a']) parseNote('a.md', part.repeat(50_000));
  assert.ok(performance.now() - start < 3000);
});

test('a note with very many links is read fast, each property link with its line', () => {
  const many = parseNote('a.md', `---\nx: "\n${Array.from({ length: 30_000 }, (_, i) => `  [[n${i}]]`).join('\n')}"\n---\n`);
  assert.deepEqual([many.links.length, many.links[0].line, many.links.at(-1).line], [30_000, 3, 30_002]);
  assert.equal(parseNote('a.md', '[[a]]'.repeat(200_000)).links.length, 200_000);
  const again = parseNote('a.md', `---\na: &a "${'[[x]]'.repeat(4000)}"\nb: [${Array(3000).fill('*a')}]\n---\n`);
  assert.deepEqual([again.propsError, again.links.length], ['There are too many values', 0]);
});

test('a link to the network is not followed, and a hidden file stays hidden behind a link', async (t) => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hubsidian-links-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.obsidian'));
  fs.mkdirSync(path.join(dir, 'real'));
  fs.writeFileSync(path.join(dir, '.obsidian/a.md'), 'x');
  fs.writeFileSync(path.join(dir, 'real/b.md'), 'x');
  fs.symlinkSync(path.join(dir, '.obsidian'), path.join(dir, 'hidden'), 'junction');
  fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'shown'), 'junction');
  assert.equal(await fileIn(dir, 'hidden/a.md'), null);
  assert.equal(await fileIn(dir, 'shown/b.md'), path.join(dir, 'real', 'b.md'));
  assert.equal(await fileIn(dir, 'real/none.md'), null);
  if (path.sep === '\\') assert.equal(await fileIn(dir, 'real/b.md::$DATA'), null);
  for (const [name, is] of [['\\\\server\\share', true], ['\\\\?\\UNC\\server\\share', true], ['\\\\wsl$\\Ubuntu\\a', false], ['C:\\a', false]]) assert.equal(isNetwork(name), is, name);
});
