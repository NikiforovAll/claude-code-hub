import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OWN, createMarkdown, hasCode, partOf } from '../app/markdown.mjs';
import { createResolver } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { parseNote } from '../plugin/plugins/hubsidian/lib/note.mjs';
import { plainLine } from '../plugin/plugins/hubsidian/lib/text.mjs';

const md = createMarkdown();
const html = (text) => md.render(text, { from: 'a.md', bodyLine: 1, resolve: createResolver(['a.md', 'x/B c.md', 'p.png', 'd.pdf', 's.mp3']), fileUrl: (p) => `/i/${p}` }).replaceAll(OWN, 'data-');
const has = (text, ...parts) => {
  const out = html(text);
  for (const part of parts) assert.ok(out.includes(part), `${part}\nis not in\n${out}`);
};

test('links', () => {
  has('[[b c]]', '<a class="internal" href="#" data-path="x/B c.md">b c</a>');
  has('[[B c#H|the text]]', 'data-sub="H">the text</a>');
  has('[m](x/B%20c.md#H)', 'data-path="x/B c.md" data-sub="H">m</a>');
  has('[[#H]]', 'data-path="a.md" data-sub="H"');
  has('[[gone]] [g](gone.md)', 'class="internal broken"', '“gone.md”');
  has('| a |\n|--|\n| [[B c\\|t]] |', '<td><a class="internal" href="#" data-path="x/B c.md">t</a></td>');
  has('`[[B c]]` \\[[B c]]', '<code>[[B c]]</code> [[B c]]');
  has('https://a.b/c', '<a href="https://a.b/c">');
  has('[n](<obsidian://open?vault=V&file=My Note.md>) [z](zotero://select/1)', '<a href="obsidian://open?vault=V&amp;file=My%20Note.md">', 'title="Hubsidian does not open “zotero:” links">z</a>');
  has('[a](x/B%20c) [[x/B c.md]] [[a#One#Two|t]]', 'data-path="x/B c.md">a</a>', 'data-path="x/B c.md">x/B c.md</a>', 'data-sub="One#Two">t</a>');
});

test('embeds and images', () => {
  has('![[B c#H]]', '<span class="embed" data-embed="x/B c.md" data-sub="H">');
  has('![[p.png|100x50]] ![alt|20](p.png)', '<img src="/i/p.png" alt="p.png" width="100" height="50">', 'alt="alt" width="20"');
  has('![[p.png#invert|300]]', 'alt="p.png" width="300" class="invert"');
  has('![250](https://a.b/c.png) ![e|10x20](https://a.b/c.png)', '<img src="https://a.b/c.png" alt="c.png" width="250">', 'alt="e" width="10" height="20"');
  has('![[d.pdf#page=3&height=400]]', '<span class="embed" data-embed="d.pdf" data-sub="page=3&amp;height=400">d.pdf</span>');
  has('![[s.mp3]] ![[d.pdf|t|30]]', 'data-embed="s.mp3"', 'data-width="30">t</span>');
  has('![](https://www.youtube.com/watch?v=1) ![x](http://a.b/c.png)', '<a href="https://www.youtube.com/watch?v=1">https://www', '<a href="http://a.b/c.png">x</a>');
  has('![[gone.png]]', 'broken');
});

test('callouts', () => {
  has('> [!tip] A **title**\n> body', '<div class="callout" data-callout="tip"', '<div class="callout-title">A <strong>title</strong></div>', 'body</p>\n</div>');
  has('> [!FAQ]-\n> body', '<details class="callout" data-callout="question"', '<summary class="callout-title">FAQ</summary>');
  has('> [!warning]+ T\n> x', 'open=""');
  has('> [!own-type]', 'data-callout="note"', 'Own-type');
  has('> [!note] a\n> > [!bug] b\n> > c\n\nafter', 'data-callout="bug"', '<p data-line="5">after</p>');
  has('> plain', '<blockquote');
});

test('every callout type and alias', () => {
  const types = {
    note: ['note'], abstract: ['abstract', 'summary', 'tldr'], info: ['info'], todo: ['todo'], tip: ['tip', 'hint', 'important'], success: ['success', 'check', 'done'], question: ['question', 'help', 'faq'],
    warning: ['warning', 'caution', 'attention'], failure: ['failure', 'fail', 'missing'], danger: ['danger', 'error'], bug: ['bug'], example: ['example'], quote: ['quote', 'cite'],
  };
  for (const [type, names] of Object.entries(types)) for (const name of names) has(`> [!${name.toUpperCase()}]`, `data-callout="${type}"`);
  has('> [!question] a\n> > [!todo] b\n> > > [!example] c', 'data-callout="question"', 'data-callout="todo"', 'data-callout="example"');
});

test('basic Markdown', () => {
  has('one\ntwo\n\nthree', 'one<br>\ntwo</p>', '<p data-line="4">three</p>');
  has('# a\n###### b', '<h1 data-line="1">a</h1>', '<h6');
  has('**a _b_ c** ***d*** ~~e~~ \\*f\\*', '<strong>a <em>b</em> c</strong>', '<em><strong>d</strong></em>', '<s>e</s>', '*f*');
  has('> q', '<blockquote');
  has('1. a\n   - b\n2) c', '<ol', '<ul', 'c</li>');
  has('- [ ] a\n\t- [?] b\n1. [x] c', 'aria-checked="false"></span>a', 'aria-checked="true"></span>b', 'aria-checked="true"></span>c');
  for (const rule of ['***', '- - -', '_ _ _']) has(`a\n\n${rule}`, '<hr');
  has('``a \` b``', '<code>a ` b</code>');
  has('    x', '<pre data-line="1"><code>x\n</code></pre>');
  has('````md\n```js\nx\n```\n````', '<code>```js\nx\n```\n</code>');
  has('a | b | c\n:-- | :-: | --:\n1 | [[B c\\|t]] | ![[p.png\\|20]]', 'text-align:center', 'text-align:right', '>t</a>', 'width="20"');
  has('1\\. no', '<p data-line="1">1. no</p>');
  has('<u>a</u> <span style="font-family: cursive">b</span>\n\n<div>\n**no**\n</div>', '<u>a</u>', '**no**');
});

test('colors of a highlight', () => {
  for (const [mark, color] of Object.entries({ '🔴': 'red', '🟠': 'orange', '🟡': 'yellow', '🟢': 'green', '🔵': 'blue', '🟣': 'purple' })) has(`==${mark}a==`, `<mark class="${color}">a</mark>`);
  has('==🔴== ==x🔴==', '<mark>🔴</mark> <mark>x🔴</mark>');
});

test('footnotes are numbered by their first use, and their texts are at the end', () => {
  const out = html('b[^n] a[^1] b[^n] ^[in **line**] [^no]\n\n[^1]: one\n[^2]: unused\n[^n]: first\n  second\n\n  - third\n\nafter');
  assert.deepEqual([...out.matchAll(/data-note-ref="(\d)"/g)].map((m) => m[1]), ['1', '2', '1', '3']);
  const [body, end] = out.split('<section class="footnotes"');
  assert.ok(body.includes('[^no]') && body.includes('after') && !body.includes('unused') && !end.includes('unused'));
  assert.match(end, /data-note-text="1">.*first<br>\nsecond<\/p>\n<ul.*third.*data-note-text="2">.*one.*data-note-text="3">in <strong>line<\/strong>/s);
  has('> a[^1]\n\n[^1]: x [[B c]]', 'data-path="x/B c.md"');
});

test('math keeps its text', () => {
  has('$a_1 * b_2 * c$ costs $5 and $6', '<code class="math">a_1 * b_2 * c</code> costs $5 and $6');
  has('x $$a\\\\b$$ y', '<code class="math" data-display="true">a\\\\b</code>');
  has('$$\na\n= b\n\n- c\n$$\nafter', '<pre class="math" data-line="1">a\n= b\n\n- c</pre>', '<p data-line="7">after</p>');
  has('- a\n  $$b$$\n  ^id', '<li data-block="id"', 'data-display="true">b</code></li>');
  has('$$ alone', '<p data-line="1">$$ alone</p>');
});

test('a block id names a paragraph, a list item, or the block before it', () => {
  has('text ^One', '<p data-block="one" data-line="1">text</p>');
  has('- a\n- b ^two', '<li data-block="two" data-line="2">b</li>');
  has('- a\n- b\n\n^three', '<ul data-block="three"');
  has('| a |\n|--|\n| b |\n^four', '<table data-block="four"');
  has('> [!tip] t\n> b\n\n^five\n\nnext', 'data-block="five"', '<p data-line="6">next</p>');
  has('```\nx\n```\n^six', '<pre data-line="1" data-block="six">');
  assert.ok(!html('> q\n\n^x').includes('^x'));
});

test('an embed shows one block, or one heading, with the links that are defined below it', () => {
  const env = { from: 'a.md', bodyLine: 1, resolve: createResolver(['a.md']), fileUrl: String };
  const tokens = md.parse('# A\npara[^1] ^p\n\n- one\n- two ^i\n  - in\n\n## B\n[x][r]\n\n# C\nend\n\n[^1]: note\n\n[r]: https://a.b', env);
  const show = (part) => md.html(partOf(tokens, part), env);
  assert.match(show({ block: 'p' }), /^<p [^>]*>para<sup>.*<\/p>\n<section.*note/s);
  assert.match(show({ block: 'i' }), /^<ul[^>]*>\n<li[^>]*>two\n<ul[^>]*>\n<li[^>]*>in<\/li>\n<\/ul>\n<\/li>\n<\/ul>\n$/);
  assert.match(show({ from: 7, to: 10 }), /^<h2[^>]*>B<\/h2>\n<p[^>]*><a href="https:\/\/a.b">x<\/a><\/p>\n$/);
  assert.equal(partOf(tokens, { block: 'none' }), null);
});

test('tasks, highlights, tags, comments and block ids', () => {
  has('- [x] a\n- [ ] b', '<li class="task"', 'aria-checked="true"></span>a', 'aria-checked="false"></span>b');
  has('==a **b**== a == b', '<mark>a <strong>b</strong></mark> a == b');
  has('#tag/x #1 a#b', 'data-tag="tag/x">#tag/x</a> #1 a#b');
  has('a%%no%%b', '<p data-line="1">ab</p>');
  has('%%\nno\n\n# no\n%%\nyes', 'yes');
  assert.ok(!html('%%\nno\n\n# no\n%%\nyes').includes('no'));
  has('text ^id-1', '>text</p>');
});

test('code and diagrams', () => {
  has('```js\n[[x]] <b>\n```', '<code>[[x]] &lt;b&gt;');
  has('```mermaid\na-->b\n```', '<pre class="mermaid" data-line="1">a--&gt;b');
  has('```dataview\nTABLE\n```', '<code>TABLE');
  assert.ok(hasCode('> ```js\n') && !hasCode('```\nx\n```'));
});

test('names and addresses cannot leave their attribute, and scripts have no link', () => {
  const out = html('[[gone" onclick="x]] ![[p.png|" onerror="x]] [a](javascript:x) [b](JaVaScRiPt:x) [c](data:text/html,x)');
  assert.ok(!/<[^>]*" on(click|error)="/.test(out));
  assert.ok(!/href="(javascript|data)/i.test(out));
});

test('hostile text renders in time that grows with its size', () => {
  const start = performance.now();
  for (const part of ['[[', '==a', '%%', '![[a', '> ', '#a ', '- [ ] ', '^[', '[^a', '$a', '$$', '$$\n', '^a\n', '[^a]: x\n', '[^a]: ']) html(part.repeat(10_000));
  html(`[^a]: x\n\n${'[^b '.repeat(50_000)}]`);
  assert.ok(performance.now() - start < 5000);
});

test('the index and the page see the same links and tags', () => {
  const samples = [
    '[[B c]] #one', '`[[B c]]` #two', '[[B c|`x`]]', '```\n[[B c]] #no\n```\n[[B c]]', '~~~\n[[B c]]\n~~~', '%%[[B c]]%% #t', '%%\n[[B c]]\n%%\n[[B c]]', '<!-- [[B c]] -->\n\n[[B c]]',
    '    [[B c]]', '- a\n\n    [[B c]]', '> - [[B c]]\n> ```\n> [[B c]]\n> ```', '[x](x/B%20c.md) [y](https://a.b/#c)', '\\[[B c]]', '`` a ` [[B c]] ``', '[[B c]', '- [ ] #a/b [[B c]] #12', 'a\\#b #c, #d.', '![[B c]]', '$$\n[[B c]]\n\n$$\n[[B c]]', 'a $$ b\n\n[[B c]]', '> $$\n> [[B c]]\n> $$', 'x[^1]\n\n[^1]: [[B c]] #t', '^[see [[B c]]]', '![[d.pdf#page=2]]', '[[B c]] ^id',
  ];
  for (const text of samples) {
    const note = parseNote('a.md', text);
    const out = html(text);
    assert.equal((out.match(/data-(?:path|embed)="/g) ?? []).length, note.links.length, `links of ${text}`);
    assert.deepEqual([...out.matchAll(/data-tag="([^"]+)"/g)].map((m) => m[1]), note.tags, `tags of ${text}`);
  }
});

test('the index and the page see the same block ids', () => {
  const samples = {
    'text ^a\nmore': [], 'text ^a': ['a'], 'text ^a\n\nmore': ['a'], 'text ^a\n# H': ['a'], 'text ^a\n- b ^b\n- c ^c': ['a', 'b', 'c'], '- a ^d\n  more': [], '1. a ^a\n2. b ^b': ['a', 'b'], '`x`^f': [], '`x` ^f': ['f'],
    '| a |\n|--|\n| b ^b |': [], '| a |\n|--|\n| b |\n\n^t': ['t'], '# H ^h\ntext': ['h'], '> a ^q\n> more': [], '> a ^q\n>\n> more': ['q'], 'a ^q\n> more': ['q'], '```\nx ^c\n```': [], 'a ^x\n***': ['x'], 'a [[B c]]^l': ['l'], 'text\nmore ^m': ['m'], 'a ^a\n2. b': [],
  };
  for (const [text, ids] of Object.entries(samples)) {
    assert.deepEqual(Object.keys(parseNote('a.md', text).blocks), ids, `index: ${text}`);
    assert.deepEqual([...html(text).matchAll(/data-block="([^"]+)"/g)].map((m) => m[1]), ids, `page: ${text}`);
  }
});

test('a line without its Markdown markers', () => {
  const cases = [
    ['- [ ] Does it', 'Does it'],
    ['> - [x] **a** b', 'a b'],
    ['## Head', 'Head'],
    ['12. one', 'one'],
    ['#tag x', '#tag x'],
    ['-5 is', '-5 is'],
  ];
  for (const [line, plain] of cases) assert.equal(plainLine(line), plain);
});
