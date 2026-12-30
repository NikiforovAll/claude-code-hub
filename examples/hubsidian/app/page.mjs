// Builds the safe DOM of a note: Markdown, sanitized, with its embeds, code and diagrams.
import { baseName, findTarget, isExternal, isImage, splitHref } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { bodyOf } from '../plugin/plugins/hubsidian/lib/text.mjs';
import DOMPurify from '../vendor/purify.es.mjs';
import { get, imageUrl } from './api.mjs';
import { createMarkdown, esc, hasCode, linkAttrs, tagLink } from './markdown.mjs';

const MAX_SHOWN = 400_000;
const MAX_EMBED_DEPTH = 4;
const MAX_EMBEDS = 50;

const SANITIZE = {
  SANITIZE_NAMED_PROPS: true,
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'option', 'dialog', 'audio', 'video', 'source', 'picture', 'svg', 'math'],
  FORBID_ATTR: ['srcset', 'autofocus', 'tabindex', 'contenteditable', 'popover', 'popovertarget'],
  RETURN_DOM_FRAGMENT: true,
};

const scripts = new Map();
function script(src) {
  if (!scripts.has(src)) {
    scripts.set(src, new Promise((resolve, reject) => {
      const el = Object.assign(document.createElement('script'), { src, onload: resolve, onerror: reject });
      document.head.append(el);
    }));
  }
  return scripts.get(src);
}

const markdown = createMarkdown({
  highlightCode: (code, language) => (globalThis.hljs?.getLanguage(language) ? globalThis.hljs.highlight(code, { language, ignoreIllegals: true }).value : null),
});

function toDom(html, env) {
  const dom = DOMPurify.sanitize(html, SANITIZE);
  for (const a of dom.querySelectorAll('a[href]:not(.internal, .tag)')) {
    const href = a.getAttribute('href');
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

// The part of a note that `![[note#heading]]` shows: up to the next heading of the same level.
function section(note, sub) {
  const body = bodyOf(note);
  if (!sub) return { text: body, bodyLine: note.bodyLine };
  if (sub.startsWith('^')) return { error: `Hubsidian does not show an embed of one block yet: ${note.name}#${sub}` };
  const heading = findTarget(note, sub);
  if (!heading) return { error: `${note.name} has no heading “${sub}”` };
  const next = note.headings.find((h) => h.line > heading.line && h.level <= heading.level);
  const lines = body.split('\n').slice(heading.line - note.bodyLine, next && next.line - note.bodyLine);
  return { text: lines.join('\n'), bodyLine: heading.line };
}

async function fillEmbeds(dom, context, chain) {
  const embeds = [...dom.querySelectorAll('.embed[data-embed]')];
  const paths = new Set(embeds.slice(0, MAX_EMBEDS - context.embeds).map((el) => el.dataset.embed));
  const notes = new Map([...paths].map((path) => [path, get('note', { path }).catch(() => null)]));
  for (const el of embeds) {
    const { embed: path, sub = '' } = el.dataset;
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
    const note = await notes.get(path);
    context.parts.add(path);
    const { text, bodyLine, error } = !note ? { error: 'The note cannot be read' } : note.error ? { error: note.error } : section(note, sub);
    if (error) {
      el.append(messageEl(error));
      continue;
    }
    el.dataset.note = path;
    if (hasCode(text)) await script('vendor/highlight.min.js').catch(() => {});
    const inside = render(text.slice(0, MAX_SHOWN), { ...context.env, from: path, bodyLine });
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
export async function drawDiagrams(dom) {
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
    Object.assign(box.dataset, { source, ...(el.dataset.line && { line: el.dataset.line }) });
    try {
      if (!drawn.has(key)) drawn.set(key, (await globalThis.mermaid.render(`diagram-${++diagrams}`, source)).svg);
      box.innerHTML = drawn.get(key);
    } catch (e) {
      const pre = Object.assign(document.createElement('pre'), { textContent: source });
      box.append(messageEl(`The diagram has an error: ${String(e.message ?? e).split('\n')[0]}`), pre);
    }
    el.replaceWith(box);
  }
  if (drawn.size > 100) drawn.clear();
}

const isDate = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d)?)?$/.test(v);
function value(v, env) {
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
  const facts = Object.entries({ created, updated, ...rest }).filter(([, v]) => v !== undefined && v !== null && v !== '');
  const html = `${group ? `<p class="group muted">${value(group, env)}</p>` : ''}<h1 class="name">${esc(note.name)}</h1>
    ${description ? `<p class="description">${value(description, env)}</p>` : ''}
    <div class="facts">${note.tags.map(tagLink).join('')}${facts.map(([k, v]) => `<span class="fact"><span class="muted">${esc(k)}</span> ${value(v, env)}</span>`).join('')}</div>`;
  const dom = Object.assign(document.createElement('header'), { className: 'properties' });
  dom.append(toDom(html, env));
  return dom;
}

// Gives {dom, parts}: `parts` are the paths of the notes that the page shows.
export async function buildNote(note, resolve, { all = false } = {}) {
  const env = { from: note.path, resolve, imageUrl, bodyLine: note.bodyLine };
  const context = { env, embeds: 0, parts: new Set([note.path]) };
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
  await drawDiagrams(inside).catch(() => {});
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

export function buildFile(path) {
  const dom = document.createDocumentFragment();
  dom.append(titleEl(path));
  if (isImage(path)) dom.append(Object.assign(new Image(), { src: imageUrl(path), alt: '' }));
  else dom.append(messageEl('Hubsidian does not show this type of file. Use “Open in Obsidian”.'));
  return dom;
}
