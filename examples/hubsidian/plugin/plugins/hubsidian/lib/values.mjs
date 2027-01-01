// The values of a base. A text, a number, a checkbox, a list and an empty value (null) are those of JavaScript, the others have a `kind`.
import { fail } from './expression.mjs';
import { keyOf, splitWikilink } from './links.mjs';
import { plural } from './text.mjs';
import { byName } from './vault.mjs';

const DATE = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?))?$/;
const UNITS = { y: 'year', year: 'year', years: 'year', M: 'month', month: 'month', months: 'month', w: 'week', week: 'week', weeks: 'week', d: 'day', day: 'day', days: 'day', h: 'hour', hour: 'hour', hours: 'hour', m: 'minute', minute: 'minute', minutes: 'minute', s: 'second', second: 'second', seconds: 'second' };
const MS = { week: 604_800_000, day: 86_400_000, hour: 3_600_000, minute: 60_000, second: 1000 };
const MONTH_MS = 30 * MS.day;

export const isKind = (v, kind) => v?.kind === kind;
export const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !v.kind;

const pad = (n, size = 2) => String(n).padStart(size, '0');
export const dateOf = (ms, hasTime = true) => ({ kind: 'date', ms, hasTime });
export function parseDate(text) {
  const [, day, time] = DATE.exec(text.trim()) ?? [];
  const ms = day ? new Date(`${day}T${time ?? '00:00'}`).getTime() : Number.NaN;
  return Number.isNaN(ms) ? null : dateOf(ms, !!time);
}
export const dayOf = ({ ms }) => dateOf(new Date(ms).setHours(0, 0, 0, 0), false);
export function dateText({ ms, hasTime }) {
  const d = new Date(ms);
  const day = `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return hasTime ? `${day}T${timeText({ ms })}` : day;
}
export const timeText = ({ ms }) => new Date(ms).toTimeString().slice(0, 8);

const durationOf = (ms, months = 0) => ({ kind: 'duration', ms, months });
export function parseDuration(text) {
  const parts = [...text.matchAll(/\s*(-?\d+(?:\.\d+)?)\s*([a-z]+)\s*,?/giy)];
  if (!parts.length || parts.map(([all]) => all).join('') !== text) return null;
  let [ms, months] = [0, 0];
  for (const [, amount, name] of parts) {
    const unit = Object.hasOwn(UNITS, name) ? UNITS[name] : null;
    if (!unit) return null;
    if (unit === 'year' || unit === 'month') months += amount * (unit === 'year' ? 12 : 1);
    else ms += amount * MS[unit];
  }
  return durationOf(ms, months);
}
const lengthOf = ({ ms, months }) => ms + months * MONTH_MS;
export const inUnit = (duration, name) => (Object.hasOwn(MS, UNITS[name] ?? '') ? lengthOf(duration) / MS[UNITS[name]] : null);

// The last day of a month stays in the month: 31 January and one month is 28 February.
function shift({ ms, hasTime }, by, sign) {
  const d = new Date(ms);
  if (by.months) {
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + sign * by.months);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  }
  const days = Math.trunc(by.ms / MS.day);
  d.setDate(d.getDate() + sign * days);
  const rest = by.ms - days * MS.day;
  const at = new Date(d.getTime() + sign * rest).getTime();
  return Number.isNaN(at) ? null : dateOf(at, hasTime || rest !== 0);
}

const asDuration = (v) => (isKind(v, 'duration') ? v : typeof v === 'string' ? parseDuration(v) : null);
const lengthIn = (v) => {
  const duration = asDuration(v);
  return duration && lengthOf(duration);
};
const asDate = (v) => (isKind(v, 'date') ? v : typeof v === 'string' ? parseDate(v) : null);

export function calculate(sign, a, b) {
  const way = { '+': 1, '-': -1 }[sign];
  if (isKind(a, 'date')) {
    if (sign === '-' && asDate(b)) return durationOf(a.ms - asDate(b).ms);
    const by = way && asDuration(b);
    if (by) return shift(a, by, way);
  }
  if (isKind(a, 'duration')) {
    const by = way && asDuration(b);
    if (by) return durationOf(a.ms + way * by.ms, a.months + way * by.months);
    if (typeof b === 'number' && sign === '*') return durationOf(a.ms * b, a.months * b);
    if (typeof b === 'number' && sign === '/') return durationOf(a.ms / b, a.months / b);
    return null;
  }
  if (sign === '+' && (typeof a === 'string' || typeof b === 'string')) return joined([a, b], '');
  if (typeof a !== 'number' || typeof b !== 'number') return null;
  const n = { '+': a + b, '-': a - b, '*': a * b, '/': a / b, '%': a % b }[sign];
  return Number.isFinite(n) ? n : null;
}

export const linkOf = (inner, resolve) => {
  const { path, sub, text } = splitWikilink(inner);
  return { kind: 'link', inner, path, text: text || path + (sub && `#${sub}`), to: resolve(path) };
};
export const innerOf = (text) => /^\s*\[\[([^[\]]{1,1000})\]\]\s*$/.exec(text)?.[1] ?? null;
// The path in the text of a link, or the text itself.
export const pathOf = (text) => splitWikilink(innerOf(text) ?? text).path;
const tagName = (text) => text.replace(/^#/, '').toLowerCase();
const isPlace = (v) => isKind(v, 'link') || isKind(v, 'file');

export function isSame(a, b) {
  if (isPlace(b) && !isPlace(a)) return isSame(b, a);
  if (isPlace(a)) {
    if (typeof b === 'string') b = { kind: 'link', path: pathOf(b), to: null };
    if (!isPlace(b)) return false;
    const [to, other] = [a, b].map((v) => (v.kind === 'file' ? v.path : v.to));
    return to && other ? to === other : a.kind === 'link' && b.kind === 'link' && keyOf(a.path) === keyOf(b.path);
  }
  if (isKind(a, 'tag') || isKind(b, 'tag')) {
    const [x, y] = [a, b].map((v) => (isKind(v, 'tag') ? v.name : v));
    return typeof x === 'string' && typeof y === 'string' && tagName(x) === tagName(y);
  }
  if (isKind(a, 'date') || isKind(b, 'date')) return !!asDate(a) && asDate(a).ms === asDate(b)?.ms;
  if (isKind(a, 'duration') || isKind(b, 'duration')) return lengthIn(a) !== null && lengthIn(a) === lengthIn(b);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => isSame(v, b[i]));
  if (isObject(a) && isObject(b)) return JSON.stringify(a) === JSON.stringify(b);
  if (typeof a === 'number' && typeof b === 'string') return b.trim() !== '' && a === Number(b);
  if (typeof a === 'string' && typeof b === 'number') return isSame(b, a);
  return a === b;
}

// Equal for the values that belong in one group of a table. A list is one value.
export function groupKey(v) {
  const parts = keyParts(v);
  return Array.isArray(parts) ? JSON.stringify(parts) : parts;
}

function keyParts(v) {
  if (isEmpty(v)) return '';
  if (Array.isArray(v)) return v.map(keyParts);
  if (isPlace(v)) return `file ${v.kind === 'file' ? v.path : (v.to ?? keyOf(v.path))}`;
  if (isKind(v, 'tag')) return `tag ${tagName(v.name)}`;
  return `${v.kind ?? typeof v} ${textOf(v)}`;
}

// Below, above or equal as a number. NaN when the two cannot be compared, so that every comparison is false.
export function difference(a, b) {
  let [x, y] = [a, b];
  if (isKind(a, 'date') || isKind(b, 'date')) [x, y] = [asDate(a)?.ms, asDate(b)?.ms];
  else if (isKind(a, 'duration') || isKind(b, 'duration')) [x, y] = [a, b].map((v) => (typeof v === 'number' ? v : lengthIn(v)));
  if (typeof x === 'string' && typeof y === 'string') return x < y ? -1 : Number(x > y);
  const [n, m] = [x, y].map((v) => (typeof v === 'object' || v === undefined || (typeof v === 'string' && !v.trim()) ? Number.NaN : Number(v)));
  return n - m;
}

export const isEmpty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) || (isObject(v) && !Object.keys(v).length);
export const isTrue = (v) => !!v && !isEmpty(v);

const MAX_TEXT = 1_000_000;
// Texts put together can get far longer than the notes they come from.
export function joined(values, between) {
  let text = '';
  for (const [i, v] of values.entries()) {
    text += (i ? between : '') + textOf(v);
    if (text.length > MAX_TEXT) fail('A text in this table gets too long. Hubsidian stopped it.');
  }
  return text;
}

export function textOf(v) {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return joined(v, ', ');
  if (typeof v !== 'object') return String(v);
  if (v.kind === 'date') return dateText(v).replace('T', ' ');
  if (v.kind === 'link') return v.text;
  if (v.kind === 'file') return v.path;
  if (v.kind === 'tag') return `#${v.name}`;
  if (v.kind === 'duration') return durationText(v);
  return JSON.stringify(v);
}

function durationText(duration) {
  let left = Math.abs(lengthOf(duration));
  const parts = [];
  for (const unit of ['day', 'hour', 'minute', 'second']) {
    const n = Math.floor(left / MS[unit]);
    left -= n * MS[unit];
    if (n && parts.length < 2) parts.push(plural(n, unit));
  }
  return `${lengthOf(duration) < 0 ? '-' : ''}${parts.join(' ') || '0 seconds'}`;
}

const MAX_KEY = 200;
// What to sort a value by, as [rank, value]. Values of one type stay together.
export function sortKey(v) {
  if (isEmpty(v)) return null;
  if (typeof v === 'number') return [0, v];
  if (isKind(v, 'date')) return [1, v.ms];
  if (isKind(v, 'duration')) return [2, lengthOf(v)];
  if (typeof v === 'boolean') return [3, Number(v)];
  return [4, textOf(Array.isArray(v) ? v.slice(0, 20) : v).slice(0, MAX_KEY)];
}
// An empty value is last in both directions.
export function compareKeys(a, b, isDown) {
  if (!a || !b) return (a ? 0 : 1) - (b ? 0 : 1);
  const n = a[0] - b[0] || (a[1] === b[1] ? 0 : a[0] === 4 ? byName(a[1], b[1]) : a[1] - b[1]);
  return isDown ? -n : n;
}
