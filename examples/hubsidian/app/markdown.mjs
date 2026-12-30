// Turns the text of a note into HTML that is not safe yet: page.mjs sanitizes it. It needs no browser.
import { baseName, isBase, isExternal, isImage, isNote, splitHref, splitWikilink, typeOf } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { BLOCK_ID, TAG, esc, isTag } from '../plugin/plugins/hubsidian/lib/text.mjs';
import markdownIt from '../vendor/markdown-it.esm.min.mjs';

const CALLOUTS = {
  note: [], abstract: ['summary', 'tldr'], info: [], todo: [], tip: ['hint', 'important'], success: ['check', 'done'], question: ['help', 'faq'],
  warning: ['caution', 'attention'], failure: ['fail', 'missing'], danger: ['error'], bug: [], example: [], quote: ['cite'],
};
const CALLOUT_OF = new Map(Object.entries(CALLOUTS).flatMap(([type, aliases]) => [type, ...aliases].map((name) => [name, type])));

const MARK_COLORS = { '🔴': 'red', '🟠': 'orange', '🟡': 'yellow', '🟢': 'green', '🔵': 'blue', '🟣': 'purple' };
export const SCHEMES = 'https?|mailto|tel|obsidian';
const OPENS = new RegExp(`^(?:(?:${SCHEMES}):|//)`, 'i');
// These are a link, not an image. Obsidian shows a video or a post, but here nothing from another site runs in the page.
// An `http:` image would let a note send requests to devices in the network of the user.
const WEB_EMBED = /^http:|^(?:https:)?\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be|twitter\.com|x\.com)\//i;
export const isWebEmbed = (src) => WEB_EMBED.test(src);

// The start of the names of our own `data-` attributes in the HTML. A note cannot know it, so page.mjs drops those that a note wrote.
export const OWN = `data-${crypto.randomUUID().slice(0, 8)}-`;
const attr = ([name, v]) => ` ${name.replace(/^data-/, OWN)}="${esc(v)}"`;
export const attrs = (all) => Object.entries(all).filter(([, v]) => v != null && v !== '' && v !== false).map(attr).join('');

export const checkBox = (checked, label) => `<span${attrs({ class: 'box', role: 'checkbox', 'aria-disabled': 'true', 'aria-checked': String(checked), 'aria-label': label })}></span>`;
export const tagLink = (name) => `<a${attrs({ class: 'tag', href: '#', 'data-tag': name })}>#${esc(name)}</a>`;

const NO_LINK = { class: 'internal broken', role: 'link', 'aria-disabled': 'true' };
// The attributes of a link to `path#sub`, seen from the note in env.from.
export function linkAttrs({ path, sub }, { from, resolve }) {
  const to = resolve(path, from);
  return to
    ? { class: 'internal', href: '#', 'data-path': to, 'data-sub': sub }
    : { ...NO_LINK, title: `Nothing in the vault is named “${path}”` };
}

// The size at the end of `text|640x480`.
function sized(all) {
  const parts = all.split('|');
  const [, width, height] = /^(\d{1,5})(?:x(\d{1,5}))?$/.exec(parts.at(-1).trim()) ?? [];
  return { text: width ? parts.slice(0, -1).join('|') : all, width, height };
}

function image(src, name, all, more) {
  const { text, width, height } = sized(all);
  return `<img${attrs({ src, alt: text || name, width, height, ...more })}>`;
}

function embed({ path, sub, text }, env) {
  const to = env.resolve(path, env.from);
  if (to && isImage(to)) return image(env.fileUrl(to), baseName(to), text, { class: sub.split('#').includes('invert') && 'invert' });
  const label = `${path}${sub ? `#${sub}` : ''}`;
  if (to && (isNote(to) || isBase(to))) return `<span${attrs({ class: 'embed', 'data-embed': to, 'data-sub': sub })}>${esc(label)}</span>`;
  if (to && typeOf(to)) {
    const { text: name, width, height } = sized(text);
    return `<span${attrs({ class: 'embed', 'data-embed': to, 'data-sub': sub, 'data-width': width, 'data-height': height })}>${esc(name || path)}</span>`;
  }
  return `<a${attrs(linkAttrs({ path, sub }, env))}>${esc(text || label)}</a>`;
}

function wikilink(state, silent) {
  const { src, pos } = state;
  const bang = src.charCodeAt(pos) === 0x21 ? 1 : 0;
  if (src.charCodeAt(pos + bang) !== 0x5b || src.charCodeAt(pos + bang + 1) !== 0x5b) return false;
  const end = src.indexOf(']]', pos + bang + 2);
  if (end < 0 || end >= state.posMax || end - pos > 1000) return false;
  const inner = src.slice(pos + bang + 2, end);
  if (!inner.trim() || /[[\]\n]/.test(inner)) return false;
  if (!silent) state.push(bang ? 'wiki_embed' : 'wiki_link', '', 0).meta = { ...splitWikilink(inner), inner };
  state.pos = end + 2;
  return true;
}

function highlight(state, silent) {
  const { src, pos, posMax } = state;
  if (!src.startsWith('==', pos) || src[pos + 2] === '=' || /\s/.test(src[pos + 2] ?? ' ')) return false;
  let end = src.indexOf('==', pos + 3);
  while (end > 0 && end - pos < 5000 && /\s/.test(src[end - 1])) end = src.indexOf('==', end + 2);
  if (end < 0 || end + 2 > posMax || end - pos >= 5000) return false;
  if (!silent) {
    const open = state.push('mark_open', 'mark', 1);
    const [first] = src.slice(pos + 2, pos + 4);
    const color = pos + 2 + first.length < end && MARK_COLORS[first];
    if (color) open.attrSet('class', color);
    state.pos = pos + 2 + (color ? first.length : 0);
    state.posMax = end;
    state.md.inline.tokenize(state);
    state.push('mark_close', 'mark', -1);
  }
  state.pos = end + 2;
  state.posMax = posMax;
  return true;
}

function tag(state, silent) {
  const { src, pos } = state;
  if (src.charCodeAt(pos) !== 0x23 || (pos > 0 && !/\s/.test(src[pos - 1]))) return false;
  TAG.lastIndex = pos;
  const found = TAG.exec(src);
  TAG.lastIndex = 0;
  if (found?.index !== pos || !isTag(found[1]) || pos + found[0].length > state.posMax) return false;
  if (!silent) state.push('tag', '', 0).content = found[1];
  state.pos = pos + found[0].length;
  return true;
}

function comment(state, silent) {
  if (!state.src.startsWith('%%', state.pos)) return false;
  const end = state.src.indexOf('%%', state.pos + 2);
  if (end < 0 || end + 2 > state.posMax || state.src.slice(state.pos, end).includes('\n')) return false;
  if (!silent) state.push('comment', '', 0);
  state.pos = end + 2;
  return true;
}

const DISPLAY_MATH = /\$\$([^]+?)\$\$/y;
const INLINE_MATH = /\$(?![\s$])([^$\n]{0,500})(?<![\s\\])\$(?!\d)/y;
function math(state, silent) {
  if (state.src.charCodeAt(state.pos) !== 0x24) return false;
  const display = state.src.startsWith('$$', state.pos);
  const pattern = display ? DISPLAY_MATH : INLINE_MATH;
  pattern.lastIndex = state.pos;
  const found = pattern.exec(state.src);
  if (!found || pattern.lastIndex > state.posMax) return false;
  if (!silent) Object.assign(state.push('math', '', 0), { content: found[1].trim(), meta: { display } });
  state.pos += found[0].length;
  return true;
}

// A block from a line that starts with `mark` to the next `mark`, on another line. The text after it is a line of its own.
const between = (mark, { mustClose, push }) => (state, start, end, silent) => {
  const textOf = (line) => state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);
  const first = textOf(start);
  if (!first.startsWith(mark) || first.includes(mark, 2)) return false;
  let last = start + 1;
  while (last < end && !textOf(last).includes(mark)) last++;
  if (mustClose && last === end) return false;
  if (silent) return true;
  const inside = [first.slice(2)];
  for (let line = start + 1; line < last; line++) inside.push(textOf(line));
  state.line = end;
  if (last < end) {
    const at = textOf(last).indexOf(mark);
    inside.push(textOf(last).slice(0, at));
    const rest = state.bMarks[last] + state.tShift[last] + at + 2;
    const text = state.src.slice(rest, state.eMarks[last]);
    state.bMarks[last] = rest;
    state.tShift[last] = state.sCount[last] = text.length - text.trimStart().length;
    state.line = text.trim() ? last : last + 1;
  }
  push?.(state, inside.join('\n').trim(), [start, last + 1]);
  return true;
};
const blockComment = between('%%', {});
const blockMath = between('$$', {
  mustClose: true,
  push: (state, content, map) => Object.assign(state.push('math_block', '', 0), { block: true, content, map }),
});

function blockId(state, start, _, silent) {
  const found = BLOCK_ID.exec(state.src.slice(state.bMarks[start] + state.tShift[start], state.eMarks[start]));
  if (!found || found.index || found[1]) return false;
  if (!silent) state.push('block_id', '', 0).content = found[2];
  state.line = start + 1;
  return true;
}

function footnote(state, start, end, silent) {
  const from = state.bMarks[start] + state.tShift[start];
  const found = /^\[\^([^\]\s]{1,200})\]:[ \t]*/.exec(state.src.slice(from, state.eMarks[start]));
  if (!found) return false;
  if (silent) return true;
  const id = found[1].toLowerCase();
  const { parentType } = state;
  state.env.footnotes ??= new Map();
  if (!state.env.footnotes.has(id)) state.env.footnotes.set(id, []);
  Object.assign(state.push('footnote_open', '', 1), { meta: { id }, map: [start, start + 1] });
  state.bMarks[start] = from + found[0].length;
  state.tShift[start] = 0;
  state.blkIndent += 2;
  state.sCount[start] = state.blkIndent;
  state.parentType = 'footnote';
  state.md.block.tokenize(state, start, end);
  state.parentType = parentType;
  state.blkIndent -= 2;
  state.push('footnote_close', '', -1);
  return true;
}

// Takes the texts of the footnotes out of the note. `html` puts those that are used at its end.
function takeFootnotes(state) {
  if (!state.env.footnotes) return;
  let depth = 0;
  let own = null;
  state.tokens = state.tokens.filter((token) => {
    if (token.type === 'footnote_open' && !depth++) {
      own = state.env.footnotes.get(token.meta.id);
      if (own.length) own = [];
    } else if (token.type === 'footnote_close') depth--;
    else if (depth) own.push(token);
    else return true;
    return false;
  });
}

const FOOTNOTE_REF = /\[\^([^\]\s]{1,200})\]/y;
function footnoteRef(state, silent) {
  const { src, pos } = state;
  if (src[pos] === '[' && src[pos + 1] === '^') {
    FOOTNOTE_REF.lastIndex = pos;
    const id = state.env.footnotes && FOOTNOTE_REF.exec(src)?.[1].toLowerCase();
    const text = id && state.env.footnotes.get(id);
    if (!text || FOOTNOTE_REF.lastIndex > state.posMax) return false;
    if (!silent) state.push('footnote_ref', '', 0).meta = { text };
    state.pos = FOOTNOTE_REF.lastIndex;
    return true;
  }
  if (src[pos] !== '^' || src[pos + 1] !== '[') return false;
  const end = state.md.helpers.parseLinkLabel(state, pos + 1);
  if (end < 0) return false;
  if (!silent) {
    const inline = Object.assign(new state.Token('inline', '', 0), { children: [] });
    state.md.inline.parse(src.slice(pos + 2, end), state.md, state.env, inline.children);
    state.push('footnote_ref', '', 0).meta = { text: [inline] };
  }
  state.pos = end + 1;
  return true;
}

function closeOf(tokens, open) {
  const { level, type } = tokens[open];
  const close = type.replace('_open', '_close');
  let i = open + 1;
  while (tokens[i].type !== close || tokens[i].level !== level) i++;
  return i;
}

function callouts(state) {
  const { tokens, Token } = state;
  for (let i = 0; i < tokens.length - 2; i++) {
    if (tokens[i].type !== 'blockquote_open' || tokens[i + 1].type !== 'paragraph_open') continue;
    const inline = tokens[i + 2];
    const found = /^\[!([^\]\n|]{1,100})(?:\|[^\]\n]*)?\]([+-]?)[ \t]*(.*)(?:\n|$)/.exec(inline.content);
    if (!found) continue;
    const [all, name, fold, title] = found;
    const type = name.trim().toLowerCase();
    const close = closeOf(tokens, i);
    const [outer, inner] = fold ? ['details', 'summary'] : ['div', 'div'];
    const { level } = tokens[i];
    const make = (kind, tagName, nesting, cls) => {
      const token = Object.assign(new Token(kind, tagName, nesting), { block: true, level });
      if (cls) token.attrSet('class', cls);
      return token;
    };
    const open = make('callout_open', outer, 1, 'callout');
    open.map = tokens[i].map;
    open.attrSet('data-callout', CALLOUT_OF.get(type) ?? 'note');
    if (fold === '+') open.attrSet('open', '');
    const head = new Token('inline', '', 0);
    head.content = title || name.trim().replace(/^./, (c) => c.toUpperCase());
    head.children = [];
    head.map = inline.map;
    tokens[close] = make('callout_close', outer, -1);
    inline.content = inline.content.slice(all.length);
    const body = inline.content.trim() ? [] : [tokens[i + 1], tokens[i + 2], tokens[i + 3]];
    tokens.splice(i, 1 + body.length, open, make('callout_title_open', inner, 1, 'callout-title'), head, make('callout_title_close', inner, -1));
  }
}

function tasks(state) {
  const { tokens } = state;
  for (let i = 0; i < tokens.length - 2; i++) {
    if (tokens[i].type !== 'list_item_open' || tokens[i + 1].type !== 'paragraph_open') continue;
    const inline = tokens[i + 2];
    const found = /^\[([^\]\n])\](?:[ \t]+|$)/u.exec(inline.content);
    if (!found) continue;
    inline.content = inline.content.slice(found[0].length);
    tokens[i].attrJoin('class', 'task');
    inline.meta = { task: found[1] };
  }
}

function taskBoxes(state) {
  for (const token of state.tokens) {
    if (token.type !== 'inline' || !token.meta?.task) continue;
    const box = new state.Token('task_box', '', 0);
    box.content = token.meta.task;
    token.children.unshift(box);
  }
}

// Marks what `^id` names. At the end of a text that is its paragraph or list item. On a line of its own it is the block before.
function blockIds(state) {
  const around = [];
  const before = [null];
  const name = (token, id) => token?.attrSet('data-block', id.toLowerCase());
  const isItem = (token) => token?.type === 'list_item_open';
  for (const token of state.tokens) {
    if (token.nesting === 1) {
      around.push(token);
      before.push(null);
    } else if (token.nesting === -1) {
      before.pop();
      before[before.length - 1] = around.pop();
    } else if (token.type === 'block_id') name(isItem(around.at(-1)) ? around.at(-1) : before.at(-1), token.content);
    else if (token.type !== 'inline') before[before.length - 1] = token;
    else if (token.content.includes('^') && !/^t[dh]_open$/.test(around.at(-1)?.type)) {
      const found = BLOCK_ID.exec(token.content);
      if (!found) continue;
      name(isItem(around.at(-2)) ? around.at(-2) : around.at(-1), found[2]);
      token.content = token.content.slice(0, found.index) + found[1].trim();
    }
  }
}

// The tokens of one block, or of the lines from `from` to before `to`. Null when there is no such block.
export function partOf(tokens, { block, from, to }) {
  if (block === undefined) {
    const first = tokens.findIndex((t) => t.map && t.level === 0 && t.map[1] > from);
    const next = tokens.findIndex((t) => t.map && t.level === 0 && t.nesting >= 0 && t.map[0] >= to);
    return first < 0 ? [] : tokens.slice(first, next < 0 ? undefined : next);
  }
  const open = tokens.findIndex((t) => t.attrGet('data-block') === block);
  if (open < 0) return null;
  if (tokens[open].nesting === 0) return [tokens[open]];
  const part = tokens.slice(open, closeOf(tokens, open) + 1);
  if (tokens[open].type !== 'list_item_open') return part;
  const list = tokens.findLastIndex((t, i) => i < open && t.nesting === 1 && t.level === tokens[open].level - 1);
  return [tokens[list], ...part, tokens[closeOf(tokens, list)]];
}

function lines(state) {
  const first = state.env.bodyLine ?? 1;
  for (const token of state.tokens) if (token.nesting >= 0 && token.block && token.map && token.type !== 'inline') token.attrSet('data-line', String(first + token.map[0]));
}

const placeOf = (token) => ({ 'data-line': token.attrGet('data-line'), 'data-block': token.attrGet('data-block') });

// Numbers the footnotes in the order of their first use in `tokens`, and adds their texts at the end.
function withFootnotes(md, tokens, env) {
  const numbers = new Map();
  const visit = (list) => {
    for (const token of list) {
      if (token.type === 'footnote_ref') {
        const { text } = token.meta;
        if (!numbers.has(text)) numbers.set(text, numbers.size + 1);
        token.meta.n = numbers.get(text);
      }
      if (token.children) visit(token.children);
    }
  };
  visit(tokens);
  const html = md.renderer.render(tokens, md.options, env);
  if (!numbers.size) return html;
  // A footnote can use another one: the loop reaches those that it adds.
  for (const text of numbers.keys()) visit(text);
  const items = [...numbers].map(([text, n]) => `<li${attrs({ 'data-note-text': n })}>${md.renderer.render(text, md.options, env)} <a${attrs({ href: '#', 'data-note-use': n, 'aria-label': 'Back to the text' })}>↩</a></li>`);
  return `${html}<section class="footnotes" role="group" aria-label="Footnotes"><ol>${items.join('')}</ol></section>`;
}

// `highlightCode(code, language)` gives HTML or null.
export function createMarkdown({ highlightCode = () => null } = {}) {
  const md = markdownIt({ html: true, linkify: true, breaks: true, maxNesting: 60 });
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

  const alt = ['paragraph', 'blockquote', 'list'];
  md.block.ruler.before('fence', 'block_comment', blockComment, { alt });
  md.block.ruler.before('fence', 'block_math', blockMath, { alt });
  md.block.ruler.before('reference', 'footnote', footnote, { alt: [...alt, 'reference'] });
  md.block.ruler.before('reference', 'block_id', blockId, { alt });
  md.inline.ruler.before('link', 'wikilink', wikilink);
  md.inline.ruler.before('link', 'footnote_ref', footnoteRef);
  md.inline.ruler.before('emphasis', 'highlight', highlight);
  md.inline.ruler.before('emphasis', 'math', math);
  md.inline.ruler.push('tag', tag);
  md.inline.ruler.push('comment', comment);
  for (const rule of [callouts, tasks, blockIds]) md.core.ruler.before('inline', rule.name, rule);
  md.core.ruler.after('inline', 'task_boxes', taskBoxes);
  md.core.ruler.push('lines', lines);
  md.core.ruler.push('footnotes', takeFootnotes);

  const { rules } = md.renderer;
  md.renderer.renderAttrs = ({ attrs: all }) => (all ?? []).map(attr).join('');
  rules.comment = rules.block_id = () => '';
  rules.math = (tokens, i) => `<code class="math"${attrs({ 'data-display': tokens[i].meta.display && 'true' })}>${esc(tokens[i].content)}</code>`;
  rules.math_block = (tokens, i) => `<pre class="math"${attrs(placeOf(tokens[i]))}>${esc(tokens[i].content)}</pre>\n`;
  rules.footnote_ref = (tokens, i) => {
    const { n } = tokens[i].meta;
    return `<sup><a${attrs({ href: '#', 'data-note-ref': n, 'aria-label': `Footnote ${n}` })}>${n}</a></sup>`;
  };
  rules.tag = (tokens, i) => tagLink(tokens[i].content);
  rules.task_box = (tokens, i) => checkBox(tokens[i].content !== ' ');
  rules.wiki_link = (tokens, i, _, env) => `<a${attrs(linkAttrs(tokens[i].meta, env))}>${esc((tokens[i].meta.text || tokens[i].meta.inner).replaceAll('`', ''))}</a>`;
  rules.wiki_embed = (tokens, i, _, env) => embed(tokens[i].meta, env);
  rules.link_open = (tokens, i, _, env) => {
    const href = tokens[i].attrGet('href');
    if (!isExternal(href)) return `<a${attrs(linkAttrs(splitHref(href), env))}>`;
    return `<a${attrs(OPENS.test(href) ? { href, title: tokens[i].attrGet('title') } : { ...NO_LINK, title: `Hubsidian does not open “${href.split(':')[0]}:” links` })}>`;
  };
  rules.image = (tokens, i, options, env, self) => {
    const src = tokens[i].attrGet('src');
    const alt = self.renderInlineAsText(tokens[i].children, options, env);
    if (!isExternal(src)) return embed({ ...splitHref(src), text: alt }, env);
    return isWebEmbed(src) ? `<a${attrs({ href: src })}>${esc(alt || src)}</a>` : image(src, baseName(src), alt);
  };
  const code = (token, language) => {
    const html = language && token.content.length < 100_000 ? highlightCode(token.content, language) : null;
    return `<pre${attrs(placeOf(token))}><code>${html ?? esc(token.content)}</code></pre>\n`;
  };
  rules.code_block = (tokens, i) => code(tokens[i], '');
  rules.fence = (tokens, i) => {
    const language = tokens[i].info.trim().split(/[\s{]/)[0].toLowerCase();
    if (!['mermaid', 'query', 'base'].includes(language)) return code(tokens[i], language);
    return `<pre class="${language}"${attrs(placeOf(tokens[i]))}>${esc(tokens[i].content)}</pre>\n`;
  };
  const html = (tokens, env) => withFootnotes(md, tokens, env);
  return {
    parse: (text, env) => md.parse(text, env),
    html,
    render: (text, env) => html(md.parse(text, env), env),
    renderInline: (text, env) => md.renderInline(text, env),
  };
}

export const hasCode = (text) => /^[ \t>]*(?:[-*+] +)?(?:`{3,}|~{3,})[ \t]*[a-z]/im.test(text);
