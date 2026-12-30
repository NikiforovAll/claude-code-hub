// Reads one note: its properties, headings, blocks, links and tags. It does not render: it only skips what is code,
// a comment or math, so that a link in one of those does not count.
import { loadAll } from './js-yaml.esm.min.mjs';
import { isExternal, noteName, splitHref, splitWikilink } from './links.mjs';
import { BLOCK_ID, TAG, isTag, plainText } from './text.mjs';

const MAX_YAML_NODES = 5000;
// How much text the aliases of YAML can add to what is written.
const MAX_YAML_MORE = 1_000_000;
const MAX_LINK = 1000;

// Text for a file's bytes. PowerShell writes UTF-16, so a byte order mark picks the encoding.
export function decode(bytes) {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  if (!utf16 && bytes.subarray(0, 8192).includes(0)) return null;
  return new TextDecoder(utf16 ?? 'utf-8').decode(bytes).replace(/\r\n?/g, '\n');
}

function toPlain(value, budget) {
  if (typeof value === 'string') budget.text -= value.length;
  if (--budget.left < 0 || budget.text < 0) throw new Error('There are too many values');
  if (Array.isArray(value)) return value.map((v) => toPlain(v, budget));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [toPlain(k, budget), toPlain(v, budget)]));
  return typeof value === 'bigint' ? String(value) : value;
}

export function parseYaml(text) {
  const [value = null, ...more] = loadAll(text);
  if (more.length) throw new Error('A line of `---` is not expected here');
  return toPlain(value, { left: 2 * MAX_YAML_NODES, text: text.length + MAX_YAML_MORE });
}

// `bodyLine` is the number of the first line after the properties, from 1.
export function splitProperties(text) {
  const open = /^---[ \t]*\n/.exec(text);
  if (!open) return { props: {}, error: null, yaml: '', body: text, bodyLine: 1 };
  const close = /^---[ \t]*$/m;
  const rest = text.slice(open[0].length);
  const end = close.exec(rest);
  if (!end) return { props: {}, error: null, yaml: '', body: text, bodyLine: 1 };
  const yaml = rest.slice(0, end.index);
  const body = rest.slice(end.index + end[0].length + 1);
  const bodyLine = yaml.split('\n').length + 2;
  try {
    const props = parseYaml(yaml) ?? {};
    if (typeof props !== 'object' || Array.isArray(props)) throw new Error('Properties must be lines of `name: value`');
    return { props, error: null, yaml, body, bodyLine };
  } catch (e) {
    return { props: {}, error: (e.reason ?? e.message).split('\n')[0], yaml, body, bodyLine };
  }
}

const isScalar = (v) => v !== null && v !== undefined && typeof v !== 'object';
const wordsOf = (value, between) => (Array.isArray(value) ? value.flat(3) : typeof value === 'string' ? value.split(between) : [value]).filter(isScalar).map((v) => String(v).trim()).filter(Boolean);

export const tagsIn = (value) => wordsOf(value, /[,\s]+/).map((t) => t.replace(/^#/, '')).filter(Boolean);

const blank = (text) => ' '.repeat(text.length);

// A link that starts outside code stays a link when its text has code in it.
function maskInlineCode(line) {
  const token = /\\.|\[\[[^[\]]{1,1000}\]\]|`+/g;
  const runs = Map.groupBy([...line.matchAll(/`+/g)].map(({ 0: { length }, index }) => ({ length, end: index + length })), (r) => r.length);
  for (const [length, list] of runs) runs.set(length, list.map((r) => r.end).reverse());
  let out = '';
  let at = 0;
  for (let found = token.exec(line); found; found = token.exec(line)) {
    const [ticks] = found;
    if (ticks[0] !== '`') continue;
    const ends = runs.get(ticks.length);
    while (ends.at(-1) <= token.lastIndex) ends.pop();
    if (!ends.length) continue;
    out += line.slice(at, found.index) + blank(line.slice(found.index, ends.at(-1)));
    at = token.lastIndex = ends.at(-1);
  }
  return out + line.slice(at);
}

// Display math that starts a line can have empty lines in it. In a paragraph it ends with the paragraph.
function mathCloses(lines, from, starts) {
  for (let i = from + 1; i < lines.length && (starts || lines[i].trim()); i++) if (lines[i].includes('$$')) return true;
  return false;
}

// Same lines, same length, with code, comments and math as spaces.
function mask(lines) {
  let fence = null;
  let until = null;
  let inList = false;
  let wasBlank = true;
  return lines.map((line, i) => {
    const bare = line.replace(/^[ \t]*(?:>[ \t]?)*/, '');
    if (fence) {
      const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(bare);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      return blank(line);
    }
    let text = line;
    if (until) {
      const end = text.indexOf(until);
      if (end < 0) return blank(line);
      text = blank(text.slice(0, end + until.length)) + text.slice(end + until.length);
      until = null;
    } else {
      const open = /^(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}|~{3,})(.*)$/.exec(bare);
      if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
        fence = open[1];
        return blank(line);
      }
      const isBlank = !line.trim();
      if (/^(?: {4}|\t)/.test(line) && wasBlank && !inList && !isBlank) return blank(line);
      if (!isBlank) {
        if (/^\s*(?:[-*+]|\d{1,9}[.)])\s/.test(line)) inList = true;
        else if (/^\S/.test(line)) inList = false;
      }
      wasBlank = isBlank;
    }
    if (text.includes('`')) text = maskInlineCode(text);
    if (text.includes('%%')) {
      const starts = text.trimStart().startsWith('%%');
      text = text.replace(/(?<!\\)%%.*?(?<!\\)%%/g, blank);
      const open = starts && text.indexOf('%%');
      if (starts && open >= 0) {
        until = '%%';
        text = text.slice(0, open) + blank(text.slice(open));
      }
    }
    if (text.includes('<!--')) {
      let out = '';
      let at = 0;
      for (let open = text.indexOf('<!--'); open >= 0; open = text.indexOf('<!--', at)) {
        const end = text.indexOf('-->', open + 4);
        if (end < 0) until = '-->';
        out += text.slice(at, open);
        at = end < 0 ? text.length : end + 3;
        out += blank(text.slice(open, at));
      }
      text = out + text.slice(at);
    }
    if (text.includes('$')) {
      text = text.replace(/\$\$.*?\$\$/g, blank);
      const open = text.indexOf('$$');
      if (open >= 0 && mathCloses(lines, i, /^(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*\$\$/.test(bare))) {
        until = '$$';
        text = text.slice(0, open) + blank(text.slice(open));
      } else text = text.replace(/(?<![\\$])\$(?![\s$])[^$]{0,500}(?<![\s\\])\$(?!\d)/g, blank);
    }
    return text;
  });
}

const WIKILINK = new RegExp(String.raw`(?<!\\)(!?)\[\[([^\[\]\n]{1,${MAX_LINK}})\]\]`, 'g');
const DESTINATION = new RegExp(String.raw`\]\((?:<([^<>\n]{1,${MAX_LINK}})>|((?:[^\s()\\]|\\.|\([^\s()]{0,200}\)){1,${MAX_LINK}}))(?:[ \t]+(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'))?[ \t]*\)`, 'y');
const DEFINITION = /^ {0,3}\[(?!\^)[^\]]{1,500}\]:[ \t]+(?:<([^<>]+)>|(\S+))/;

function labelStart(line, end) {
  let depth = 0;
  for (let i = end - 1; i >= Math.max(0, end - 500); i--) {
    if (line[i - 1] === '\\') continue;
    if (line[i] === ']') depth++;
    else if (line[i] === '[' && depth-- === 0) return i;
  }
  return -1;
}

function linksOf(line, at) {
  const links = [];
  if (line.includes('[[')) {
    for (const { 0: raw, 2: inner, index } of line.matchAll(WIKILINK)) links.push({ ...splitWikilink(inner), raw, line: at, start: index });
  }
  const add = (href, text, raw, start) => {
    if (!isExternal(href)) links.push({ ...splitHref(href), text, raw, line: at, start });
  };
  for (let i = line.indexOf(']('); i >= 0; i = line.indexOf('](', i + 2)) {
    DESTINATION.lastIndex = i;
    const found = DESTINATION.exec(line);
    const start = found ? labelStart(line, i) : -1;
    if (start < 0) continue;
    add(found[1] ?? found[2], line.slice(start + 1, i), line.slice(start, i + found[0].length), start);
  }
  const definition = line.includes(']:') && DEFINITION.exec(line);
  if (definition) add(definition[1] ?? definition[2], '', definition[0].trim(), definition[0].search(/\S/));
  return links;
}

// The body with spaces in place of code, comments, math and links into the vault, so each place in it stays the same.
export const withoutLinks = (body) =>
  mask(body.split('\n')).map((line) => {
    if (!line.includes('[')) return line;
    let out = '';
    for (const { start, raw } of linksOf(line, 0).sort((a, b) => a.start - b.start)) {
      if (start >= out.length) out += line.slice(out.length, start) + blank(raw);
    }
    return out + line.slice(out.length);
  }).join('\n');

function propertyLinks(props, yaml) {
  const lineOf = new Map();
  yaml.split('\n').forEach((line, i) => {
    if (line.includes('[')) for (const { raw } of linksOf(line, 0)) if (!lineOf.has(raw)) lineOf.set(raw, i);
  });
  const links = [];
  const visit = (value) => {
    if (typeof value === 'string' && value.includes('[[')) {
      for (const link of linksOf(value, 0)) links.push({ ...link, line: (lineOf.get(link.raw) ?? 0) + 2 });
    } else if (value && typeof value === 'object') for (const v of Object.values(value)) visit(v);
  };
  visit(props);
  return links;
}

const QUOTE = /^[ \t]*(?:>[ \t]?)*/;
const NEW_BLOCK = /^\s*(?:$|(?:[-*+]|1[.)]|#{1,6})\s|`{3}|~{3}|\$\$|%%|\^[A-Za-z0-9-]+\s*$|([-*_])(?:\s*\1){2,}\s*$)/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s/;
const ALONE = /^\s*(?:#{1,6}\s|\^)/;
const quotes = (line) => QUOTE.exec(line)[0].replace(/[^>]/g, '').length;

// True when the paragraph, heading or list item of `line` does not go on in the `next` line.
function endsBlock(line, next = '') {
  if (ALONE.test(line.replace(QUOTE, '')) || quotes(next) > quotes(line)) return true;
  const text = next.replace(QUOTE, '');
  return NEW_BLOCK.test(text) || (/^\s*\d{1,9}[.)]\s/.test(text) && LIST_ITEM.test(line.replace(QUOTE, '')));
}

export function parseNote(path, text) {
  const { props, error, yaml, body, bodyLine } = splitProperties(text);
  const lines = body.split('\n');
  const masked = mask(lines);
  const headings = [];
  const blocks = {};
  const links = yaml.includes('[[') ? propertyLinks(props, yaml) : [];
  const tags = new Map(tagsIn(props.tags).map((t) => [t.toLowerCase(), t]));
  masked.forEach((line, i) => {
    const at = bodyLine + i;
    if (line.includes('[')) for (const link of linksOf(line, at)) links.push(link);
    if (line.includes('#')) {
      const atx = /^ {0,3}(#{1,6})(?=[ \t]|$)/.exec(line);
      if (atx) headings.push({ level: atx[1].length, text: plainText(lines[i].slice(atx[0].length).trim().replace(/(?:^|[ \t])#+$/, '')), line: at });
      for (const [, tag] of line.matchAll(TAG)) if (isTag(tag) && !tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
    }
    if (line.includes('^')) {
      // Code before the id is only spaces in `line`, so the text itself must match too.
      const id = BLOCK_ID.exec(line) && BLOCK_ID.exec(lines[i]);
      if (id && endsBlock(lines[i], lines[i + 1])) blocks[id[2].toLowerCase()] = at;
    }
    const setext = /^ {0,3}(=+|-+)[ \t]*$/.exec(line);
    if (setext && masked[i - 1]?.trim() && !/^\s*([-*+>#|]|\d+[.)]|\|)/.test(masked[i - 1])) headings.push({ level: setext[1][0] === '=' ? 1 : 2, text: plainText(lines[i - 1]), line: at - 1 });
  });
  return {
    path,
    name: noteName(path),
    description: isScalar(props.description) ? String(props.description) : '',
    group: isScalar(props.group) ? String(props.group).trim() : '',
    aliases: wordsOf(props.aliases, ','),
    tags: [...tags.values()],
    props,
    propsError: error,
    bodyLine,
    headings,
    blocks,
    links,
  };
}
