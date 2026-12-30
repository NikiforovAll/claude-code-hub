import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMarkdown, hasCode } from '../app/markdown.mjs';
import { createResolver } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { parseNote } from '../plugin/plugins/hubsidian/lib/note.mjs';
import { plainLine } from '../plugin/plugins/hubsidian/lib/text.mjs';

const md = createMarkdown();
const html = (text) => md.render(text, { from: 'a.md', bodyLine: 1, resolve: createResolver(['a.md', 'x/B c.md', 'p.png', 'd.pdf']), imageUrl: (p) => `/i/${p}` });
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
});

test('embeds and images', () => {
  has('![[B c#H]]', '<span class="embed" data-embed="x/B c.md" data-sub="H">');
  has('![[p.png|100x50]] ![alt|20](p.png)', '<img src="/i/p.png" alt="p.png" width="100" height="50">', 'alt="alt" width="20"');
  has('![[d.pdf]]', '<a class="internal" href="#" data-path="d.pdf">d.pdf</a>');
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
  for (const part of ['[[', '==a', '%%', '![[a', '> ', '#a ', '- [ ] ']) html(part.repeat(10_000));
  assert.ok(performance.now() - start < 5000);
});

test('the index and the page see the same links and tags', () => {
  const samples = [
    '[[B c]] #one', '`[[B c]]` #two', '[[B c|`x`]]', '```\n[[B c]] #no\n```\n[[B c]]', '~~~\n[[B c]]\n~~~', '%%[[B c]]%% #t', '%%\n[[B c]]\n%%\n[[B c]]', '<!-- [[B c]] -->\n\n[[B c]]',
    '    [[B c]]', '- a\n\n    [[B c]]', '> - [[B c]]\n> ```\n> [[B c]]\n> ```', '[x](x/B%20c.md) [y](https://a.b/#c)', '\\[[B c]]', '`` a ` [[B c]] ``', '[[B c]', '- [ ] #a/b [[B c]] #12', 'a\\#b #c, #d.', '![[B c]]',
  ];
  for (const text of samples) {
    const note = parseNote('a.md', text);
    const out = html(text);
    assert.equal((out.match(/data-(?:path|embed)="/g) ?? []).length, note.links.length, `links of ${text}`);
    assert.deepEqual([...out.matchAll(/data-tag="([^"]+)"/g)].map((m) => m[1]), note.tags, `tags of ${text}`);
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
