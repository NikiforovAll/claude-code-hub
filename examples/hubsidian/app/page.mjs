// Builds the safe DOM of a note: Markdown, sanitized, with its embeds, code and diagrams.
import { baseName, findTarget, isBase, isExternal, isImage, isNote, splitHref, typeOf } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { MAX_QUERY, marksOf, parseQuery, unknownIn } from '../plugin/plugins/hubsidian/lib/query.mjs';
import { bodyOf, esc } from '../plugin/plugins/hubsidian/lib/text.mjs';
import DOMPurify from '../vendor/purify.es.mjs';
import { fileUrl, get } from './api.mjs';
import { OWN, SCHEMES, checkBox, createMarkdown, hasCode, isWebEmbed, linkAttrs, partOf, tagLink } from './markdown.mjs';
import { countText, hitsHtml } from './rows.mjs';

const MAX_SHOWN = 400_000;
const MAX_EMBED_DEPTH = 4;
const MAX_EMBEDS = 50;
const MAX_QUERIES = 20;
const MAX_HITS = 50;

const SANITIZE = {
  SANITIZE_NAMED_PROPS: true,
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'option', 'dialog', 'audio', 'video', 'source', 'picture', 'svg', 'math', 'map', 'area', 'label', 'datalist', 'canvas', 'meter', 'progress', 'marquee', 'template'],
  FORBID_ATTR: ['srcset', 'autofocus', 'tabindex', 'contenteditable', 'popover', 'popovertarget', 'for'],
  ALLOWED_URI_REGEXP: new RegExp(String.raw`^(?:(?:${SCHEMES}):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))`, 'i'),
  RETURN_DOM_FRAGMENT: true,
};

// A page, a video or a sound of another site is a link: it must not load, run or play in the page.
DOMPurify.addHook('uponSanitizeElement', (el, { tagName }) => {
  if (!['iframe', 'video', 'audio', 'embed', 'object', 'img'].includes(tagName)) return;
  const src = el.getAttribute('src') ?? el.getAttribute('data') ?? el.querySelector('source')?.getAttribute('src') ?? '';
  if (tagName === 'img' ? !isWebEmbed(src) : !/^(?:https?:)?\/\//i.test(src)) return;
  el.before(Object.assign(el.ownerDocument.createElement('a'), { href: src, textContent: el.getAttribute('title') || el.getAttribute('alt') || src }));
  if (tagName === 'img') el.remove();
});

const scripts = new Map();
function load(url, tag, props) {
  if (!scripts.has(url)) {
    scripts.set(url, new Promise((resolve, reject) => {
      document.head.append(Object.assign(document.createElement(tag), props, { onload: resolve, onerror: reject }));
    }));
  }
  return scripts.get(url);
}
const script = (src) => load(src, 'script', { src });
const styles = (href) => load(href, 'link', { rel: 'stylesheet', href });

const markdown = createMarkdown({
  highlightCode: (code, language) => (globalThis.hljs?.getLanguage(language) ? globalThis.hljs.highlight(code, { language, ignoreIllegals: true }).value : null),
});

// The attributes that Hubsidian made get their short name. The page acts on them, so those that a note wrote go away.
function takeOwn(dom) {
  for (const el of dom.querySelectorAll('*')) {
    for (const name of el.getAttributeNames()) {
      if (!name.startsWith('data-')) continue;
      if (name.startsWith(OWN)) el.setAttribute(`data-${name.slice(OWN.length)}`, el.getAttribute(name));
      el.removeAttribute(name);
    }
  }
}

// With other properties, or a class of the page that cuts text off, a note could hide text from the reader or cover it.
const STYLES = ['color', 'background-color', 'text-align', 'font-weight', 'font-style', 'text-decoration', 'width', 'max-width'];
const PAGE_CLASSES = ['keys', 'row', 'tool', 'quote', 'more', 'folded'];
function takeSafeLook(dom) {
  for (const el of dom.querySelectorAll('[style]')) {
    const kept = STYLES.map((name) => [name, el.style.getPropertyValue(name)]).filter(([, v]) => v);
    el.removeAttribute('style');
    for (const [name, v] of kept) el.style.setProperty(name, v);
  }
  for (const el of dom.querySelectorAll('[class]')) el.classList.remove(...PAGE_CLASSES);
}

const openApart = (a) => {
  a.setAttribute('target', '_blank');
  a.setAttribute('rel', 'noopener noreferrer');
};

export function toDom(html, env) {
  const dom = DOMPurify.sanitize(html, SANITIZE);
  takeOwn(dom);
  takeSafeLook(dom);
  for (const a of dom.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (href === '#' || /^obsidian:/i.test(href)) continue;
    if (isExternal(href)) openApart(a);
    else {
      a.removeAttribute('href');
      for (const [k, v] of Object.entries(linkAttrs(splitHref(href), env))) if (v) a.setAttribute(k, v);
    }
  }
  for (const pre of dom.querySelectorAll('pre')) pre.tabIndex = 0;
  for (const img of dom.querySelectorAll('img')) img.loading = 'lazy';
  for (const table of dom.querySelectorAll('table')) {
    const box = Object.assign(document.createElement('div'), { className: 'table', tabIndex: 0 });
    table.replaceWith(box);
    box.append(table);
  }
  return dom;
}

const render = (text, env) => toDom(markdown.render(text, env), env);

const messageEl = (text) => Object.assign(document.createElement('span'), { className: 'notice', textContent: text });
function notHereEl(text, path) {
  const el = messageEl(text);
  const button = Object.assign(document.createElement('button'), { className: 'btn', textContent: 'Open in Obsidian' });
  button.dataset.obsidian = path;
  el.append(button);
  return el;
}

// The part of a note that an embed shows, as {html, text} or {error}: all of it, one block, or a heading up to the next one of its level.
// The whole note is read, because its links and footnotes can be defined below that part. Only a long note is cut first.
function embedOf(note, sub, env, parsed) {
  const target = sub ? findTarget(note, sub) : { line: note.bodyLine };
  if (!target) return { error: `${note.name} has no ${sub.startsWith('^') ? 'block' : 'heading'} “${sub}”` };
  const { path, bodyLine } = note;
  const next = target.level && note.headings.find((h) => h.line > target.line && h.level <= target.level);
  let text = bodyOf(note);
  let first = bodyLine;
  if (text.length > MAX_SHOWN && sub) {
    const all = text.split('\n');
    if (target.level) {
      text = all.slice(target.line - bodyLine, next && next.line - bodyLine).join('\n');
      first = target.line;
    } else {
      text = all.slice(0, target.line - bodyLine + 1).join('\n').slice(-MAX_SHOWN);
      first = target.line - text.split('\n').length + 1;
    }
  }
  text = firstPart(text);
  const key = `${path}:${first}`;
  if (!parsed.has(key)) {
    const own = { ...env, from: path, bodyLine: first, footnotes: undefined };
    parsed.set(key, { own, tokens: markdown.parse(text, own) });
  }
  const { own, tokens } = parsed.get(key);
  const part = !sub ? tokens : partOf(tokens, target.level ? { from: target.line - first, to: next ? next.line - first : Infinity } : { block: target.block });
  return part ? { text, own, html: () => markdown.html(part, own) } : { error: `Hubsidian cannot show the block “${sub}” of ${note.name}` };
}

// A sound, a video or a PDF. `sub` is what comes after `#`: `page=3&height=400` for a PDF, `t=30` for the others.
function playerEl(path, { sub = '', width, height } = {}) {
  const type = typeOf(path);
  const isPdf = type === 'application/pdf';
  const wanted = sub.split('&');
  const hash = wanted.find((part) => (isPdf ? /^page=\d{1,6}$/ : /^t=[\d.,:]{1,30}$/).test(part));
  const el = Object.assign(document.createElement(isPdf ? 'iframe' : type.split('/')[0]), { className: 'player', title: baseName(path) });
  const src = fileUrl(path) + (hash ? `#${hash}` : '');
  if (width) el.style.width = `${width}px`;
  const tall = height ?? (isPdf && wanted.find((part) => /^height=\d{1,5}$/.test(part))?.slice(7));
  if (tall) el.style.height = `${tall}px`;
  if (isPdf) return Object.assign(el, { loading: 'lazy', src });
  // `startPlayers` starts the load, because moving the element to the document of the page would stop it.
  el.dataset.src = src;
  el.addEventListener('error', () => el.replaceWith(notHereEl(`This browser cannot play ${baseName(path)}.`, path)));
  return Object.assign(el, { controls: true, preload: 'metadata' });
}

async function fillEmbeds(dom, context, chain) {
  const embeds = [...dom.querySelectorAll('.embed[data-embed]')];
  const paths = new Set(embeds.slice(0, MAX_EMBEDS - context.embeds).map((el) => el.dataset.embed).filter(isNote));
  const notes = new Map([...paths].map((path) => [path, get('note', { path }).catch(() => null)]));
  for (const el of embeds) {
    const { embed: path, sub = '', width, height } = el.dataset;
    const name = el.textContent;
    el.replaceChildren();
    const head = Object.assign(document.createElement('a'), { className: 'internal embed-name', href: '#', textContent: name });
    Object.assign(head.dataset, { path, sub });
    el.append(head);
    if (chain.includes(path) || chain.length > MAX_EMBED_DEPTH) {
      el.append(messageEl('This note is already open above, so it is not shown again.'));
      continue;
    }
    if (++context.embeds > MAX_EMBEDS) {
      el.append(messageEl(`A page shows at most ${MAX_EMBEDS} embeds.`));
      continue;
    }
    context.parts.add(path);
    if (!isNote(path)) {
      if (isBase(path)) el.append(baseEl({ base: path, view: sub, from: chain.at(-1) }));
      else if (typeOf(path)) el.append(playerEl(path, { sub, width, height }));
      continue;
    }
    const note = await notes.get(path);
    const { html, own, text, error } = !note ? { error: 'The note cannot be read' } : note.error ? { error: note.error } : embedOf(note, sub, context.env, context.parsed);
    if (error) {
      el.append(messageEl(error));
      continue;
    }
    el.dataset.note = path;
    if (hasCode(text)) await script('vendor/highlight.min.js').catch(() => {});
    const inside = toDom(html(), own);
    await fillEmbeds(inside, context, [...chain, path]);
    el.append(inside);
  }
}

// The place of a table, which bases.mjs fills. `from` is the file that shows it.
function baseEl(data) {
  const el = Object.assign(document.createElement('div'), { className: 'base' });
  Object.assign(el.dataset, data);
  return el;
}

function boxBases(dom, from) {
  for (const el of dom.querySelectorAll('pre.base')) el.replaceWith(baseEl({ ...el.dataset, text: el.textContent, from: el.closest('.embed')?.dataset.note ?? from }));
}

// Each `query` block becomes a box, which `fillQueries` fills when the note is on the page.
function boxQueries(dom) {
  for (const el of dom.querySelectorAll('pre.query')) {
    const query = el.textContent.trim();
    const box = Object.assign(document.createElement('div'), { className: 'query', innerHTML: `${query && `<p class="muted">Search: <code>${esc(query)}</code></p>`}<div></div>` });
    Object.assign(box.dataset, el.dataset, { query });
    el.replaceWith(box);
  }
}

function whyNot(query, i) {
  if (i >= MAX_QUERIES) return `A page shows at most ${MAX_QUERIES} searches.`;
  if (query.length > MAX_QUERY) return `This search is longer than ${MAX_QUERY} characters.`;
  const unknown = unknownIn(query);
  if (unknown) return `Hubsidian cannot run this search: it does not know “${unknown}”.`;
  return parseQuery(query).length ? '' : 'This search is empty.';
}

// Runs the searches of the page one by one, also again after a change, and stops when the reader goes to another note.
const results = new WeakMap();
export async function fillQueries(page) {
  let isSlow = false;
  for (const [i, box] of [...page.querySelectorAll('.query[data-query]')].entries()) {
    const { query } = box.dataset;
    const error = isSlow ? 'Not run, because a search above took too long.' : whyNot(query, i);
    const found = error ? null : await get('search', { q: query, block: 1 }).catch((e) => {
      isSlow = e.code === 'slow';
      return null;
    });
    if (!box.isConnected) return;
    const hits = found?.results.slice(0, MAX_HITS);
    const html = hits ? `<ul>${hitsHtml(hits, marksOf(parseQuery(query)))}</ul><p class="muted">${countText(hits.length, found.total)}</p>` : `<p class="notice">${esc(error || 'The search did not work.')}</p>`;
    if (results.get(box) !== html) box.lastElementChild.innerHTML = html;
    results.set(box, html);
  }
}

const hex = (color) => {
  const g = new OffscreenCanvas(1, 1).getContext('2d');
  g.fillStyle = color;
  g.fillRect(0, 0, 1, 1);
  return `#${[...g.getImageData(0, 0, 1, 1).data].slice(0, 3).map((n) => n.toString(16).padStart(2, '0')).join('')}`;
};

let diagrams = 0;
const drawn = new Map();
// A node of the class `internal-link` opens the note that it names.
function linkNodes(box, { resolve, from }) {
  for (const node of box.querySelectorAll('.internal-link')) {
    const to = resolve(node.textContent.trim(), box.closest('[data-note]')?.dataset.note ?? from);
    if (!to) continue;
    node.dataset.path = to;
    node.setAttribute('role', 'link');
    node.setAttribute('tabindex', '0');
  }
}

const MAX_FORMULA = 5000;
async function drawMath(dom) {
  const all = dom.querySelectorAll('.math');
  if (!all.length) return;
  await Promise.all([script('vendor/katex/katex.min.js'), styles('vendor/katex/katex.min.css')]);
  for (const el of all) {
    const isBlock = el.tagName === 'PRE';
    const box = Object.assign(document.createElement(isBlock ? 'div' : 'span'), { className: 'math' });
    for (const name of ['line', 'block']) if (el.dataset[name]) box.dataset[name] = el.dataset[name];
    try {
      if (el.textContent.length > MAX_FORMULA) throw new Error('The formula is too long');
      globalThis.katex.render(el.textContent, box, { displayMode: isBlock || !!el.dataset.display, trust: false, strict: false, maxSize: 50, errorColor: 'var(--color-danger)' });
      el.replaceWith(box);
    } catch (e) {
      el.classList.add('wrong');
      el.title = String(e.message ?? e);
    }
  }
}

export async function drawDiagrams(dom, links) {
  const all = dom.querySelectorAll('pre.mermaid, .diagram');
  if (!all.length) return;
  await script('vendor/mermaid.min.js');
  const style = getComputedStyle(document.documentElement);
  const token = (name) => hex(style.getPropertyValue(name));
  const [bg, subtle, text, border, accent] = ['bg', 'bg-subtle', 'text', 'text-muted', 'accent'].map((n) => token(`--color-${n}`));
  const themeVariables = { background: bg, primaryColor: subtle, primaryTextColor: text, primaryBorderColor: border, lineColor: border, secondaryColor: subtle, tertiaryColor: bg, noteBkgColor: subtle, noteTextColor: text, noteBorderColor: accent, fontFamily: style.getPropertyValue('--font-sans') };
  const theme = JSON.stringify(themeVariables);
  globalThis.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: 'base', themeVariables, flowchart: { padding: 10, nodeSpacing: 36, rankSpacing: 34 } });
  for (const el of all) {
    const source = el.dataset.source ?? el.textContent;
    const key = `${theme}\n${source}`;
    const box = Object.assign(document.createElement('div'), { className: 'diagram' });
    Object.assign(box.dataset, { source, ...(el.dataset.line && { line: el.dataset.line }), ...(el.dataset.block && { block: el.dataset.block }) });
    try {
      if (!drawn.has(key)) drawn.set(key, (await globalThis.mermaid.render(`diagram-${++diagrams}`, source)).svg);
      box.innerHTML = drawn.get(key);
      box.querySelectorAll('a').forEach(openApart);
    } catch (e) {
      const pre = Object.assign(document.createElement('pre'), { textContent: source });
      box.append(messageEl(`The diagram has an error: ${String(e.message ?? e).split('\n')[0]}`), pre);
    }
    el.replaceWith(box);
    linkNodes(box, links);
  }
  if (drawn.size > 100) drawn.clear();
}

const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const TIME = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d)?)?$/.test(v) && !Number.isNaN(Date.parse(v));
const isBlank = (v) => v === undefined || v === null || v === '' || v.length === 0;
export function value(v, env) {
  if (isBlank(v)) return '<span class="muted">empty</span>';
  if (typeof v === 'boolean') return checkBox(v, String(v));
  if (Array.isArray(v)) return v.map((x) => value(x, env)).join(', ');
  if (v && typeof v === 'object') return esc(JSON.stringify(v));
  if (isDate(v)) return esc(v.length > 10 ? TIME.format(new Date(v)) : DAY.format(new Date(`${v}T00:00`)));
  if (typeof v !== 'string') return esc(v);
  return v.split(/(\[\[[^[\]]{1,1000}\]\])/).map((part, i) => {
    if (i % 2) return markdown.renderInline(part, env);
    return /^https?:\/\/\S+$/.test(part) ? `<a href="${esc(part)}">${esc(part).replace(/\/(?=[^/])/g, '/<wbr>')}</a>` : esc(part);
  }).join('');
}

// A value with more characters gets a row of its own when the attributes are in two columns.
const MAX_SHORT = 30;
// With more attributes, a narrow page shows the first ones and a button for the rest.
const MAX_ROWS = 10;
let showsAll = false;
function foldEl(list, count) {
  const button = Object.assign(document.createElement('button'), { className: 'more' });
  const draw = () => {
    list.classList.toggle('folded', !showsAll);
    button.textContent = showsAll ? 'Show fewer' : `Show all ${count} attributes`;
    button.setAttribute('aria-expanded', showsAll);
  };
  button.addEventListener('click', () => {
    showsAll = !showsAll;
    draw();
  });
  draw();
  return button;
}

function head(note, env) {
  const { description, tags, group, type, created, updated, ...rest } = note.props;
  const facts = Object.entries({ ...(isBlank(type) && { type }), ...rest, created, updated }).filter(([, v]) => v !== undefined);
  const name = `<h1 class="name">${esc(note.name)}</h1>`;
  const html = `${group ? `<p class="group muted">${value(group, env)}</p>` : ''}${isBlank(type) ? name : `<div class="named">${name}<span class="type">${value(type, env)}</span></div>`}
    ${description ? `<p class="description">${value(description, env)}</p>` : ''}
    <div class="tags">${note.tags.map(tagLink).join('')}</div>
    <dl class="facts">${facts.map(([k, v]) => `<div class="fact"><dt>${esc(k)}</dt> <dd>${value(v, env)}</dd></div>`).join('')}</dl>`;
  const dom = Object.assign(document.createElement('header'), { className: 'properties' });
  dom.append(toDom(html, env));
  const rows = [...dom.querySelectorAll('.fact')];
  const long = rows.filter((row) => row.lastElementChild.textContent.length > MAX_SHORT);
  for (const row of long) row.classList.add('long');
  const dates = rows.slice(rows.length - [created, updated].filter((v) => v !== undefined).length);
  const list = dom.querySelector('.facts');
  list.append(...long, ...dates);
  if (rows.length > MAX_ROWS) list.after(foldEl(list, rows.length));
  return dom;
}

// Gives {dom, parts}: `parts` are the paths of the notes that the page shows.
export async function buildNote(note, resolve, { all = false } = {}) {
  const env = { from: note.path, resolve, fileUrl, bodyLine: note.bodyLine };
  const context = { env, embeds: 0, parsed: new Map(), parts: new Set([note.path]) };
  const dom = document.createDocumentFragment();
  dom.append(head(note, env));
  if (note.error) {
    dom.append(messageEl(note.error));
    return { dom, parts: context.parts };
  }
  const body = bodyOf(note);
  if (note.propsError) {
    const yaml = note.text.split('\n').slice(1, note.bodyLine - 2).join('\n');
    const raw = Object.assign(document.createElement('pre'), { textContent: yaml, tabIndex: 0 });
    dom.append(messageEl(`The properties cannot be read: ${note.propsError}`), raw);
  }
  const text = firstPart(body, all);
  if (hasCode(text)) await script('vendor/highlight.min.js').catch(() => {});
  const inside = render(text, env);
  const title = inside.firstElementChild;
  const isName = title?.tagName === 'H1' && title.textContent.trim().toLowerCase() === note.name.toLowerCase();
  if (isName) title.remove();
  await fillEmbeds(inside, context, [note.path]);
  boxQueries(inside);
  boxBases(inside, note.path);
  await Promise.all([drawDiagrams(inside, env), drawMath(inside)].map((drawn) => drawn.catch(() => {})));
  dom.append(inside);
  if (text.length < body.length) dom.append(showAllEl(text.length, body.length));
  return { dom, parts: context.parts, titleLine: isName ? Number(title.dataset.line) : 0 };
}

const titleEl = (path) => Object.assign(document.createElement('h1'), { className: 'name', textContent: baseName(path) });

const showAllEl = (shown, whole) => {
  const more = messageEl(`This note is long. The page shows the first ${Math.round((shown / whole) * 100)}%. `);
  more.append(Object.assign(document.createElement('button'), { className: 'btn', id: 'all', textContent: 'Show all' }));
  return more;
};

// The first part of a long text, up to the end of a line.
const firstPart = (text, all) => (all || text.length <= MAX_SHOWN ? text : text.slice(0, text.lastIndexOf('\n', MAX_SHOWN) + 1 || MAX_SHOWN));

export function buildSource(note, { all = false } = {}) {
  const dom = document.createDocumentFragment();
  const text = firstPart(note.text, all);
  const source = Object.assign(document.createElement('pre'), { className: 'source', tabIndex: 0 });
  text.split(/\r?\n/).forEach((line, i) => {
    const el = Object.assign(document.createElement('span'), { textContent: `${line}\n` });
    el.dataset.line = i + 1;
    source.append(el);
  });
  dom.append(titleEl(note.path), source);
  if (text.length < note.text.length) dom.append(showAllEl(text.length, note.text.length));
  return { dom, parts: new Set([note.path]) };
}

// `old` are the players from before the note was drawn again: one that plays goes on.
export const playersIn = (dom) => new Map([...dom.querySelectorAll('[data-src]')].map((el) => [el.dataset.src, { el, playing: !el.paused }]));
export function startPlayers(dom, old = new Map()) {
  for (const el of dom.querySelectorAll('[data-src]')) {
    const kept = old.get(el.dataset.src);
    if (!kept) el.src = el.dataset.src;
    else {
      old.delete(el.dataset.src);
      el.replaceWith(kept.el);
      if (kept.playing) kept.el.play().catch(() => {});
    }
  }
}

export function buildFile(path, sub) {
  const dom = document.createDocumentFragment();
  dom.append(titleEl(path));
  if (isImage(path)) dom.append(Object.assign(new Image(), { src: fileUrl(path), alt: '' }));
  else if (typeOf(path)) dom.append(Object.assign(playerEl(path, { sub }), { className: 'player whole' }));
  else if (isBase(path)) {
    const box = baseEl({ base: path, view: sub, from: path });
    box.classList.add('whole');
    dom.append(box);
  } else dom.append(notHereEl('Hubsidian does not show this type of file.', path));
  return dom;
}
