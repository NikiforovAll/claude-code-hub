// Turns the text of a note into HTML that is not safe yet: page.mjs sanitizes it. It needs no browser.
import { baseName, isExternal, isImage, isNote, splitHref, splitWikilink } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { TAG, isTag } from '../plugin/plugins/hubsidian/lib/text.mjs';
import markdownIt from '../vendor/markdown-it.esm.min.mjs';

const CALLOUTS = {
  note: [], abstract: ['summary', 'tldr'], info: [], todo: [], tip: ['hint', 'important'], success: ['check', 'done'], question: ['help', 'faq'],
  warning: ['caution', 'attention'], failure: ['fail', 'missing'], danger: ['error'], bug: [], example: [], quote: ['cite'],
};
const CALLOUT_OF = new Map(Object.entries(CALLOUTS).flatMap(([type, aliases]) => [type, ...aliases].map((name) => [name, type])));

export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const attrs = (all) => Object.entries(all).filter(([, v]) => v != null && v !== '').map(([k, v]) => ` ${k}="${esc(v)}"`).join('');

export const tagLink = (name) => `<a${attrs({ class: 'tag', href: '#', 'data-tag': name })}>#${esc(name)}</a>`;

// The attributes of a link to `path#sub`, seen from the note in env.from.
export function linkAttrs({ path, sub }, { from, resolve }) {
  const to = resolve(path, from);
  return to
    ? { class: 'internal', href: '#', 'data-path': to, 'data-sub': sub }
    : { class: 'internal broken', role: 'link', 'aria-disabled': 'true', title: `Nothing in the vault is named “${path}”` };
}

const size = (text) => /^(\d{1,5})(?:x(\d{1,5}))?$/.exec(text ?? '');

function image(path, alt, env) {
  const [last] = alt.split('|').slice(-1);
  const wanted = size(last.trim());
  const text = wanted ? alt.split('|').slice(0, -1).join('|') : alt;
  return `<img${attrs({ src: isExternal(path) ? path : env.imageUrl(path), alt: text || baseName(path), width: wanted?.[1], height: wanted?.[2] })}>`;
}

function embed({ path, sub, text }, env) {
  const to = env.resolve(path, env.from);
  if (to && isImage(to)) return image(to, text, env);
  const label = `${path}${sub ? `#${sub}` : ''}`;
  if (to && isNote(to)) return `<span${attrs({ class: 'embed', 'data-embed': to, 'data-sub': sub })}>${esc(label)}</span>`;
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
    state.push('mark_open', 'mark', 1);
    state.pos = pos + 2;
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

function blockComment(state, start, end, silent) {
  const textOf = (line) => state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);
  const first = textOf(start);
  if (!first.startsWith('%%') || first.includes('%%', 2)) return false;
  if (silent) return true;
  for (let line = start + 1; line < end; line++) {
    const at = textOf(line).indexOf('%%');
    if (at < 0) continue;
    const rest = state.bMarks[line] + state.tShift[line] + at + 2;
    const blank = state.eMarks[line] - rest - state.src.slice(rest, state.eMarks[line]).trimStart().length;
    state.bMarks[line] = rest;
    state.tShift[line] = state.sCount[line] = blank;
    state.line = state.src.slice(rest, state.eMarks[line]).trim() ? line : line + 1;
    return true;
  }
  state.line = end;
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
    const make = (kind, tagName, nesting, cls) => {
      const token = new Token(kind, tagName, nesting);
      token.block = true;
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

const BLOCK_ID = /(^|[ \t]|\])\^[A-Za-z0-9-]{1,200}[ \t]*$/;
function blockIds(state) {
  for (const token of state.tokens) if (token.type === 'inline' && token.content.includes('^')) token.content = token.content.replace(BLOCK_ID, (_, before) => before.trim());
}

function lines(state) {
  const first = state.env.bodyLine ?? 1;
  for (const token of state.tokens) if (token.nesting >= 0 && token.block && token.map && token.type !== 'inline') token.attrSet('data-line', String(first + token.map[0]));
}

// `highlightCode(code, language)` gives HTML or null.
export function createMarkdown({ highlightCode = () => null } = {}) {
  const md = markdownIt({ html: true, linkify: true, breaks: true, maxNesting: 60 });
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

  md.block.ruler.before('fence', 'block_comment', blockComment, { alt: ['paragraph', 'blockquote', 'list'] });
  md.inline.ruler.before('link', 'wikilink', wikilink);
  md.inline.ruler.before('emphasis', 'highlight', highlight);
  md.inline.ruler.push('tag', tag);
  md.inline.ruler.push('comment', comment);
  for (const rule of [callouts, tasks, blockIds]) md.core.ruler.before('inline', rule.name, rule);
  md.core.ruler.after('inline', 'task_boxes', taskBoxes);
  md.core.ruler.push('lines', lines);

  const { rules } = md.renderer;
  rules.comment = () => '';
  rules.tag = (tokens, i) => tagLink(tokens[i].content);
  rules.task_box = (tokens, i) => `<span class="box" role="checkbox" aria-disabled="true" aria-checked="${tokens[i].content !== ' '}"></span>`;
  rules.wiki_link = (tokens, i, _, env) => `<a${attrs(linkAttrs(tokens[i].meta, env))}>${esc((tokens[i].meta.text || tokens[i].meta.inner).replaceAll('`', ''))}</a>`;
  rules.wiki_embed = (tokens, i, _, env) => embed(tokens[i].meta, env);
  rules.link_open = (tokens, i, _, env) => {
    const href = tokens[i].attrGet('href');
    return `<a${attrs(isExternal(href) ? { href, title: tokens[i].attrGet('title') } : linkAttrs(splitHref(href), env))}>`;
  };
  rules.image = (tokens, i, options, env, self) => {
    const src = tokens[i].attrGet('src');
    const alt = self.renderInlineAsText(tokens[i].children, options, env);
    return isExternal(src) ? image(src, alt, env) : embed({ ...splitHref(src), text: alt }, env);
  };
  const code = (token, language) => {
    const html = language && token.content.length < 100_000 ? highlightCode(token.content, language) : null;
    return `<pre${attrs({ 'data-line': token.attrGet('data-line') })}><code>${html ?? esc(token.content)}</code></pre>\n`;
  };
  rules.code_block = (tokens, i) => code(tokens[i], '');
  rules.fence = (tokens, i) => {
    const language = tokens[i].info.trim().split(/[\s{]/)[0].toLowerCase();
    if (language !== 'mermaid') return code(tokens[i], language);
    return `<pre class="mermaid"${attrs({ 'data-line': tokens[i].attrGet('data-line') })}>${esc(tokens[i].content)}</pre>\n`;
  };
  return md;
}

export const hasCode = (text) => /^[ \t>]*(?:[-*+] +)?(?:`{3,}|~{3,})[ \t]*[a-z]/im.test(text);
