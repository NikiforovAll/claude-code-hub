// The language of the search box: words, "exact phrase", -word, tag:, path: and [property:value]. All else is text.
import { wordsPattern } from './text.mjs';

const TERM = /(-?)(?:"([^"]*)"?|\[([^[\]:"]+):([^\]]*)(?:\]|$)|(tag|path):(?:"([^"]*)"?|(\S*))|(\S+))/giu;
const UNKNOWN = /(?<![^\s(-])(?:OR(?![^\s)])|(?:file|content|match-case|ignore-case|line|block|section|task|task-todo|task-done):)|(?<![^\s(:-])\/\S(?:.*\S)?\/(?!\S)|[()]|\[[^[\]:]+\]|\[[^[\]:]+:\s*(?:[<>]|null\s*\])/u;
export const MAX_QUERY = 500;
const MAX_LETTERS = 60;
const MAX_NAME = 200;
const MAX_NAMES = 100;

const unquote = (text) => text.trim().replace(/^"([^"]*)"?$/, '$1').trim();
const has = (text) => new RegExp(wordsPattern(text), 'iu');

// The terms of a query, as {kind, not, value, key}. One without a value, such as `tag:`, is not finished and left out.
export const bareTag = (text) => text.replace(/^#|\/+$/g, '');
// The key of an object by its name in any case, or undefined.
export const keyIn = (object, name) => (Object.hasOwn(object, name) ? name : Object.keys(object).find((k) => k.toLowerCase() === name.toLowerCase()));

export function parseQuery(query) {
  const terms = [];
  for (const [, minus, phrase, key, wanted, operator, quoted, bare, word] of query.normalize('NFC').matchAll(TERM)) {
    const not = minus === '-';
    if (phrase !== undefined) terms.push({ kind: 'phrase', not, value: phrase.trim() });
    else if (key !== undefined) terms.push({ kind: 'property', not, key: key.trim().toLowerCase(), value: unquote(wanted) });
    else if (operator) {
      const kind = operator.toLowerCase();
      const text = (quoted ?? bare).trim();
      terms.push({ kind, not, value: kind === 'tag' ? bareTag(text) : text });
    }
    else if (word !== '-') terms.push({ kind: 'word', not, value: word });
  }
  return terms.filter((t) => t.value);
}

export const isInTag = (tags, tag) => tags.some((t) => `${t.toLowerCase()}/`.startsWith(`${tag.toLowerCase()}/`));

const isText = ({ kind }) => kind === 'word' || kind === 'phrase';
// The words and phrases to mark, as one expression with one group, or null.
export function marksOf(terms) {
  const texts = terms.filter((t) => isText(t) && !t.not).map((t) => wordsPattern(t.value));
  return texts.length ? new RegExp(`(${texts.join('|')})`, 'iu') : null;
}

// The name and the aliases of a note as whole words, as one expression with one group, or null. A name of one letter does not count.
export function marksOfNames({ name, aliases }) {
  const names = [name, ...aliases].map((n) => n.normalize('NFC').trim()).filter((n) => n.length > 1 && n.length <= MAX_NAME).slice(0, MAX_NAMES).sort((a, b) => b.length - a.length);
  return names.length ? new RegExp(`(?<![\\p{L}\\p{N}_#])(${names.map(wordsPattern).join('|')})(?![\\p{L}\\p{N}_])`, 'iu') : null;
}

// The first thing in a query of Obsidian that is only text here, or ''.
export function unknownIn(query) {
  const open = query.replace(/"[^"]*"/g, '""');
  return UNKNOWN.exec(open)?.[0].trim() ?? '';
}

// The values of a property that match, as text. A number or a checkbox must be equal; a text only has the value in it.
export function propertyHits(props, { key, value }) {
  const name = keyIn(props, key);
  if (name === undefined) return [];
  const test = has(value);
  return [props[name]].flat(3).filter((v) => (typeof v === 'string' ? test.test(v) : v !== null && typeof v !== 'object' && String(v) === value.toLowerCase())).map((v) => `${name}: ${v}`);
}

// A function that tells whether a note has what the term asks for.
export function testOf(term) {
  const { kind, not, value } = term;
  const text = has(value);
  const hit = (note) => {
    if (kind === 'tag') return isInTag(note.tags, value);
    if (kind === 'path') return text.test(note.path);
    if (kind === 'property') return propertyHits(note.props, term).length > 0;
    return text.test([note.name, note.description, ...note.aliases, ...note.tags].join('\n')) || text.test(note.text);
  };
  return not ? (note) => !hit(note) : hit;
}

export const isWord = (term) => term.kind === 'word' && !term.not;
export const lettersOf = (terms) => terms.filter(isWord).map((t) => t.value).join('');

// Where the letters are in a name, in their order, when each one starts a word or follows the one before: `dn` and
// `daino` are both in "Daily notes". Gives the places by character, or null.
export function looseMatch(name, letters) {
  const wanted = [...letters.toLowerCase()];
  if (wanted.length < 2 || wanted.length > MAX_LETTERS || name.length > MAX_NAME) return null;
  // Most names do not have the letters at all.
  const small = name.toLowerCase();
  let at = -1;
  for (const c of wanted) if ((at = small.indexOf(c, at + 1)) < 0) return null;
  const chars = [...name];
  const lower = chars.map((c) => c.toLowerCase());
  const isPart = (c) => /[\p{L}\p{M}\p{N}]/u.test(c ?? '');
  const starts = chars.flatMap((c, i) => (isPart(c) && (!isPart(chars[i - 1]) || (/\p{Lu}/u.test(c) && /\p{Ll}/u.test(chars[i - 1]))) ? [i] : []));
  const dead = new Set();
  const path = [];
  const walk = (n, from) => {
    if (n === wanted.length) return true;
    const id = n * (chars.length + 1) + from;
    if (dead.has(id)) return false;
    for (const i of n ? [from, ...starts.filter((s) => s > from)] : starts) {
      if (lower[i] !== wanted[n]) continue;
      path[n] = i;
      if (walk(n + 1, i + 1)) return true;
    }
    dead.add(id);
    return false;
  };
  return walk(0, 0) ? path : null;
}
