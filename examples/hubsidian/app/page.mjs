// Builds the safe DOM of a note: Markdown, sanitized, with its embeds, code and diagrams.
import { baseName, findTarget, isExternal, isImage, isNote, splitHref, typeOf } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { bodyOf } from '../plugin/plugins/hubsidian/lib/text.mjs';
import DOMPurify from '../vendor/purify.es.mjs';
import { fileUrl, get } from './api.mjs';
import { SCHEMES, checkBox, createMarkdown, esc, hasCode, isWebEmbed, linkAttrs, partOf, tagLink } from './markdown.mjs';

const MAX_SHOWN = 400_000;
const MAX_EMBED_DEPTH = 4;
const MAX_EMBEDS = 50;

const SANITIZE = {
  SANITIZE_NAMED_PROPS: true,
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'option', 'dialog', 'audio', 'video', 'source', 'picture', 'svg', 'math'],
  FORBID_ATTR: ['srcset', 'autofocus', 'tabindex', 'contenteditable', 'popover', 'popovertarget'],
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

function toDom(html, env) {
  const dom = DOMPurify.sanitize(html, SANITIZE);
  for (const a of dom.querySelectorAll('a[href]:not(.internal, .tag)')) {
    const href = a.getAttribute('href');
    if (/^obsidian:/i.test(href)) continue;
    if (isExternal(href)) Object.assign(a, { target: '_blank', rel: 'noopener noreferrer' });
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
  el.addEventListener('error', () => el.replaceWith(messageEl(`This browser cannot play ${baseName(path)}. Use “Open in Obsidian”.`)));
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
      if (typeOf(path)) el.append(playerEl(path, { sub, width, height }));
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
    } catch (e) {
      const pre = Object.assign(document.createElement('pre'), { textContent: source });
      box.append(messageEl(`The diagram has an error: ${String(e.message ?? e).split('\n')[0]}`), pre);
    }
    el.replaceWith(box);
    linkNodes(box, links);
  }
  if (drawn.size > 100) drawn.clear();
}

const isDate = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d)?)?$/.test(v) && !Number.isNaN(Date.parse(v));
function value(v, env) {
  if (v === null || v === '' || v?.length === 0) return '<span class="muted">empty</span>';
  if (typeof v === 'boolean') return checkBox(v, String(v));
  if (Array.isArray(v)) return v.map((x) => value(x, env)).join(', ');
  if (v && typeof v === 'object') return esc(JSON.stringify(v));
  if (isDate(v)) return esc(new Date(v.length > 10 ? v : `${v}T00:00`).toLocaleString(undefined, { dateStyle: 'medium', ...(v.length > 10 && { timeStyle: 'short' }) }));
  if (typeof v !== 'string') return esc(v);
  return v.split(/(\[\[[^[\]]{1,1000}\]\])/).map((part, i) => {
    if (i % 2) return markdown.renderInline(part, env);
    return /^https?:\/\/\S+$/.test(part) ? `<a href="${esc(part)}">${esc(part)}</a>` : esc(part);
  }).join('');
}

function head(note, env) {
  const { description, tags, group, created, updated, ...rest } = note.props;
  const facts = Object.entries({ created, updated, ...rest }).filter(([, v]) => v !== undefined);
  const html = `${group ? `<p class="group muted">${value(group, env)}</p>` : ''}<h1 class="name">${esc(note.name)}</h1>
    ${description ? `<p class="description">${value(description, env)}</p>` : ''}
    <div class="facts">${note.tags.map(tagLink).join('')}${facts.map(([k, v]) => `<span class="fact"><span class="muted">${esc(k)}</span> ${value(v, env)}</span>`).join('')}</div>`;
  const dom = Object.assign(document.createElement('header'), { className: 'properties' });
  dom.append(toDom(html, env));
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
  else dom.append(messageEl('Hubsidian does not show this type of file. Use “Open in Obsidian”.'));
  return dom;
}
