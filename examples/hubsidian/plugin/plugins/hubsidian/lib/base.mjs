// Runs a base: its filters, columns, sorting and groups, over the files of an index. Formulas, summaries and views other than a table are not here.
import { BaseError, fail, parseExpression } from './expression.mjs';
import { baseName, dirName, extName, keyOf, noteName } from './links.mjs';
import { parseYaml, tagsIn } from './note.mjs';
import { bareTag, isInTag, keyIn } from './query.mjs';
import { calculate, compareKeys, dateOf, dateText, dayOf, difference, groupKey, innerOf, inUnit, isEmpty, isKind, isObject, isSame, isTrue, joined, linkOf, parseDate, parseDuration, pathOf, sortKey, textOf, timeText } from './values.mjs';
import { byName } from './vault.mjs';

const MAX_MS = 1000;
const MAX_BASE = 200_000;
const MAX_COLUMNS = 50;
const MAX_CELL = 300;
const MAX_ITEMS = 50;
const MAX_LEVELS = 30;
const MAX_FILTERS = 200;

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const listOf = (v) => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);

function spend(run, n = 1) {
  run.steps -= n;
  if (run.steps > 0) return;
  run.steps = 1000;
  if (performance.now() > run.until) fail('This table takes too long. Hubsidian stopped it.');
}

const fileRef = (path) => ({ kind: 'file', path });
const statOf = (run, path, name) => (run.index.notes.get(path) ?? run.index.stats.get(path))?.[name] ?? null;
const time = (ms) => (ms === null ? null : dateOf(ms));
const linksIn = (run, path) => {
  const links = run.index.outgoing(path);
  spend(run, links.length);
  return links;
};
const asLinks = (links) => links.map(({ path, sub, text, to }) => ({ kind: 'link', path, inner: `${to ?? path}${sub && `#${sub}`}${text && `|${text}`}`, text: text || path, to }));

const FILE_FIELDS = {
  file: (_, path) => fileRef(path),
  name: (_, path) => baseName(path),
  basename: (_, path) => baseName(path).replace(/(?<=.)\.[^.]*$/, ''),
  path: (_, path) => path,
  folder: (_, path) => dirName(path) || '/',
  ext: (_, path) => extName(path),
  size: (run, path) => statOf(run, path, 'size'),
  ctime: (run, path) => time(statOf(run, path, 'ctime')),
  mtime: (run, path) => time(statOf(run, path, 'mtime')),
  tags: (run, path) => (run.index.notes.get(path)?.tags ?? []).map((name) => ({ kind: 'tag', name })),
  links: (run, path) => asLinks(linksIn(run, path)),
  embeds: (run, path) => asLinks(linksIn(run, path).filter(({ raw }) => raw.startsWith('!'))),
  backlinks: (run, path) => {
    const links = run.index.backlinks(path);
    spend(run, links.length);
    return [...new Set(links.map(({ from }) => from))].map(fileRef);
  },
  properties: (run, path) => run.index.notes.get(path)?.props ?? {},
};
const DATE_FIELDS = { year: 'getFullYear', month: 'getMonth', day: 'getDate', hour: 'getHours', minute: 'getMinutes', second: 'getSeconds', millisecond: 'getMilliseconds' };

// A value as it is in the properties of the note `from`.
function toValue(run, raw, from) {
  if (typeof raw === 'string') {
    const inner = raw.includes('[[') ? innerOf(raw) : null;
    return inner ? linkOf(inner, (path) => run.index.resolve(path, from)) : (parseDate(raw) ?? raw);
  }
  if (Array.isArray(raw)) {
    spend(run, raw.length);
    return raw.map((v) => toValue(run, v, from));
  }
  return raw ?? null;
}

// A long text or list costs more than a short one.
function weigh(run, v) {
  spend(run, typeof v === 'string' ? 1 + (v.length >> 8) : Array.isArray(v) ? 1 + v.length : 1);
  return v;
}

function ownValue(object, name) {
  const key = keyIn(object, name);
  return key === undefined ? null : object[key];
}

function property(run, path, name) {
  const note = run.index.notes.get(path);
  if (!note) return null;
  const raw = ownValue(note.props, name);
  return name.toLowerCase() === 'tags' ? tagsIn(raw).map((tag) => ({ kind: 'tag', name: tag })) : toValue(run, raw, path);
}

function fieldOf(run, of, name, from) {
  if (of === null) return null;
  if (of.kind === 'file') return Object.hasOwn(FILE_FIELDS, name) ? FILE_FIELDS[name](run, of.path) : null;
  if (of.kind === 'date') return Object.hasOwn(DATE_FIELDS, name) ? new Date(of.ms)[DATE_FIELDS[name]]() + (name === 'month') : null;
  if (of.kind === 'duration') return inUnit(of, name);
  if (name === 'length' && (typeof of === 'string' || Array.isArray(of))) return of.length;
  return isObject(of) ? toValue(run, ownValue(of, name), from) : null;
}

const fileOf = (run, v, from) => {
  if (isKind(v, 'file')) return v.path;
  if (isKind(v, 'link')) return v.to;
  return typeof v === 'string' ? run.index.resolve(pathOf(v), from) : null;
};
const refOf = (run, v, from) => {
  const path = fileOf(run, v, from);
  return path ? fileRef(path) : null;
};
const has = (run, of, value) => {
  if (typeof of === 'string') return of.includes(textOf(value));
  if (!Array.isArray(of)) return false;
  spend(run, of.length);
  return of.some((v) => isSame(v, value));
};
const onText = (run) => (_, of, ...args) => (typeof of === 'string' ? run(of, ...args) : null);
const onNumber = (run) => (_, of, ...args) => (typeof of === 'number' ? run(of, ...args) : null);
const onDate = (run) => (_, of) => (isKind(of, 'date') ? run(of) : null);
const onList = (run) => (_, of, ...args) => (Array.isArray(of) ? run(of, ...args) : null);
const onFile = (act) => (run, of, ...args) => (isKind(of, 'file') ? act(run, of.path, ...args) : null);
const digits = (n) => Math.min(Math.max(Math.trunc(n) || 0, 0), 20);
const typeName = (v) => (v === null ? 'null' : Array.isArray(v) ? 'list' : (v.kind ?? typeof v));

const METHODS = {
  isEmpty: (_, of) => isEmpty(of),
  isTruthy: (_, of) => isTrue(of),
  isType: (_, of, type) => typeName(of) === type,
  toString: (_, of) => textOf(of),
  contains: has,
  containsAll: (run, of, ...values) => values.every((v) => has(run, of, v)),
  containsAny: (run, of, ...values) => values.some((v) => has(run, of, v)),
  startsWith: onText((of, start) => of.startsWith(textOf(start))),
  endsWith: onText((of, end) => of.endsWith(textOf(end))),
  lower: onText((of) => of.toLowerCase()),
  title: onText((of) => of.toLowerCase().replace(/(?<!\S)\S/gu, (c) => c.toUpperCase())),
  trim: onText((of) => of.trim()),
  abs: onNumber(Math.abs),
  ceil: onNumber(Math.ceil),
  floor: onNumber(Math.floor),
  round: onNumber((of, n) => Math.round(of * 10 ** digits(n)) / 10 ** digits(n)),
  toFixed: onNumber((of, n) => of.toFixed(digits(n))),
  join: onList((of, between) => joined(of, textOf(between))),
  date: onDate(dayOf),
  time: onDate(timeText),
  keys: (_, of) => (isObject(of) ? Object.keys(of) : null),
  asFile: (run, of) => refOf(run, of),
  asLink: onFile((_, path, text) => ({ kind: 'link', path, inner: `${path}${text ? `|${textOf(text)}` : ''}`, text: textOf(text) || noteName(path), to: path })),
  linksTo: (run, of, other) => {
    const path = fileOf(run, of);
    return !!path && hasLink(run, path, other);
  },
  hasLink: onFile((run, path, other) => hasLink(run, path, other)),
  hasProperty: onFile((run, path, name) => keyIn(run.index.notes.get(path)?.props ?? {}, textOf(name)) !== undefined),
  hasTag: onFile((run, path, ...tags) => tags.some((tag) => isInTag(run.index.notes.get(path)?.tags ?? [], bareTag(textOf(tag))))),
  inFolder: onFile((_, path, folder) => {
    const inside = keyOf(textOf(folder)).replace(/^\/+|\/+$/g, '');
    return !inside || keyOf(path).startsWith(`${inside}/`);
  }),
};

function hasLink(run, path, other) {
  const to = fileOf(run, other, path);
  const links = linksIn(run, path);
  if (to) return links.some((link) => link.to === to);
  const name = typeof other === 'string' ? pathOf(other) : other?.path;
  return !!name && links.some((link) => !link.to && keyOf(link.path) === keyOf(name));
}

const numbers = (values) => values.flat().filter((v) => typeof v === 'number');
const FUNCTIONS = {
  now: (run) => dateOf(run.now),
  today: (run) => dayOf({ ms: run.now }),
  date: (_, __, v) => (isKind(v, 'date') ? v : typeof v === 'string' ? parseDate(v) : null),
  duration: (_, __, v) => (typeof v === 'string' ? parseDuration(v) : isKind(v, 'duration') ? v : null),
  number: (_, __, v) => {
    if (isKind(v, 'date')) return v.ms;
    const n = typeof v === 'string' && !v.trim() ? Number.NaN : Number(v ?? Number.NaN);
    return Number.isFinite(n) ? n : null;
  },
  list: (_, __, v) => (Array.isArray(v) ? v : [v]),
  min: (_, __, ...values) => (numbers(values).length ? numbers(values).reduce((a, b) => Math.min(a, b)) : null),
  max: (_, __, ...values) => (numbers(values).length ? numbers(values).reduce((a, b) => Math.max(a, b)) : null),
  link: (run, from, v, text) => {
    if (isKind(v, 'file')) return METHODS.asLink(run, v, text);
    if (typeof v !== 'string' || /^https?:/i.test(v)) return v;
    return linkOf((innerOf(v) ?? v) + (text ? `|${textOf(text)}` : ''), (path) => run.index.resolve(path, from));
  },
  file: (run, from, v) => refOf(run, v, from),
};

// What such a function gives is the same for every row when its arguments are.
const FIXED = new Set(['now', 'today', 'date', 'duration', 'number', 'list', 'min', 'max']);
function isFixed({ type, name, args, items, of, a, b }) {
  if (type === 'value') return true;
  if (type === 'list') return items.every(isFixed);
  if (type === 'call') return FIXED.has(name) && args.every(isFixed);
  if (type === 'not' || type === 'minus') return isFixed(of);
  return type === 'both' && isFixed(a) && isFixed(b);
}
const thisFile = (node) => node.type === 'name' && node.name === 'this';
const isFileName = (node) => (node.type === 'name' && node.name === 'file') || (node.type === 'field' && node.name === 'file' && thisFile(node.of));

// Turns the tree of an expression into a function of (run, path), where `path` is the file of the row.
function compile(node) {
  const make = build(node);
  if (node.type === 'value' || !isFixed(node)) return make;
  let kept;
  return (run, path) => {
    kept ??= { value: make(run, path) };
    return kept.value;
  };
}

function build(node) {
  const { type, name } = node;
  if (type === 'value') return () => node.value;
  if (type === 'list') {
    const items = node.items.map(compile);
    return (run, path) => items.map((item) => item(run, path));
  }
  if (type === 'name') {
    if (name === 'file') return (_, path) => fileRef(path);
    if (name === 'this') return (run) => fileRef(run.from);
    if (name === 'note') return (run, path) => run.index.notes.get(path)?.props ?? {};
    if (name === 'formula') fail('it does not know formulas yet');
    return (run, path) => property(run, path, name);
  }
  if (type === 'field' || type === 'at') {
    if (type === 'field' && isFileName(node.of) && !Object.hasOwn(FILE_FIELDS, name)) fail(`it does not know “file.${name}”`);
    const of = compile(node.of);
    const key = type === 'at' ? compile(node.key) : () => name;
    const isNote = node.of.type === 'name' && node.of.name === 'note';
    const isThis = thisFile(node.of);
    return (run, path) => {
      spend(run);
      const wanted = key(run, path);
      if (isNote) return property(run, path, textOf(wanted));
      if (isThis) return wanted === 'file' ? fileRef(run.from) : property(run, run.from, textOf(wanted));
      const value = of(run, path);
      if (Array.isArray(value) && typeof wanted === 'number') return value[wanted] ?? null;
      return fieldOf(run, value, textOf(wanted), path);
    };
  }
  if (type === 'call' || type === 'method') {
    if (type === 'call' && name === 'if') {
      const [test, yes, no] = [0, 1, 2].map((i) => compile(node.args[i] ?? { type: 'value', value: null }));
      return (run, path) => (isTrue(test(run, path)) ? yes : no)(run, path);
    }
    const known = type === 'call' ? FUNCTIONS : METHODS;
    if (!Object.hasOwn(known, name)) fail(`it does not know “${name}()”`);
    const args = node.args.map(compile);
    const of = type === 'method' ? compile(node.of) : (_, path) => path;
    return (run, path) => {
      return known[name](run, weigh(run, of(run, path)), ...args.map((arg) => weigh(run, arg(run, path))));
    };
  }
  if (type === 'not') {
    const of = compile(node.of);
    return (run, path) => !isTrue(of(run, path));
  }
  if (type === 'minus') return compile({ type: 'both', sign: '-', a: { type: 'value', value: 0 }, b: node.of });
  const [a, b] = [compile(node.a), compile(node.b)];
  if (node.sign === '&&') return (run, path) => (isTrue(a(run, path)) ? b(run, path) : false);
  if (node.sign === '||') return (run, path) => {
    const first = a(run, path);
    return isTrue(first) ? first : b(run, path);
  };
  return (run, path) => {
    return operate(node.sign, weigh(run, a(run, path)), weigh(run, b(run, path)));
  };
}

function operate(sign, x, y) {
  if (sign === '==') return isSame(x, y);
  if (sign === '!=') return !isSame(x, y);
  if (sign === '<') return difference(x, y) < 0;
  if (sign === '>') return difference(x, y) > 0;
  if (sign === '<=') return difference(x, y) <= 0;
  if (sign === '>=') return difference(x, y) >= 0;
  return calculate(sign, x, y);
}

function compileFilter(filter, count = { left: MAX_FILTERS }, level = 0) {
  if (isEmpty(filter)) return () => true;
  if (--count.left < 0 || level > MAX_LEVELS) fail('The base has too many filters.');
  if (!isMap(filter)) {
    const text = String(filter);
    try {
      const test = compile(parseExpression(text));
      return (run, path) => isTrue(test(run, path));
    } catch (e) {
      if (!(e instanceof BaseError)) throw e;
      return fail(`Hubsidian cannot run the filter “${text.slice(0, 200)}”: ${e.message}.`);
    }
  }
  const [[kind, inner], ...more] = Object.entries(filter);
  if (more.length || !['and', 'or', 'not'].includes(kind)) fail(`A group of filters must have one of “and”, “or” and “not”, not “${Object.keys(filter).join('”, “').slice(0, 200)}”.`);
  const tests = listOf(inner).filter((f) => !isEmpty(f)).map((f) => compileFilter(f, count, level + 1));
  if (!tests.length) return () => true;
  if (kind === 'and') return (run, path) => tests.every((test) => test(run, path));
  if (kind === 'or') return (run, path) => tests.some((test) => test(run, path));
  return (run, path) => !tests.some((test) => test(run, path));
}

const FILE_TITLES = { name: 'File name', basename: 'Name', path: 'Path', folder: 'Folder', ext: 'Type', size: 'Size', ctime: 'Created', mtime: 'Modified', tags: 'Tags', links: 'Links', embeds: 'Embeds', backlinks: 'Linked from', properties: 'Properties', file: 'File' };
// The full name of a property: `status` is `note.status`.
const idOf = (name) => (/^(?:note|file|formula)\./.test(name) ? name : `note.${name}`);
// A function that gives the property of a row, or null for one that is not supported.
function reader(id) {
  const [kind, name] = [id.slice(0, id.indexOf('.')), id.slice(id.indexOf('.') + 1)];
  if (kind === 'note') return (run, path) => property(run, path, name);
  return kind === 'file' && Object.hasOwn(FILE_FIELDS, name) ? (run, path) => FILE_FIELDS[name](run, path) : null;
}

const namesOf = (list) => cut(list.map(({ id }) => id).join(', '));
const cut = (text) => (text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}…` : text);
// What the page shows for a value: {path} for a file, {tag}, or a value as in the properties of a note.
function cellOf(v) {
  if (Array.isArray(v)) return [...v.slice(0, MAX_ITEMS).map(cellOf), ...(v.length > MAX_ITEMS ? ['…'] : [])];
  if (typeof v === 'string') return cut(v);
  if (isObject(v)) return cut(JSON.stringify(v));
  if (v?.kind === 'file') return { path: v.path };
  if (v?.kind === 'tag') return { tag: v.name };
  if (v?.kind === 'link') return `[[${v.inner}]]`;
  if (v?.kind === 'date') return dateText(v);
  return v?.kind ? textOf(v) : v;
}

const sortOf = ({ property: name, column, direction }) => {
  const id = idOf(String(name ?? column ?? ''));
  return { id, isDown: String(direction).toUpperCase() === 'DESC', read: reader(id) };
};

function parseBase(text) {
  let base;
  if (text.length > MAX_BASE) fail('The base is too large.');
  try {
    base = parseYaml(text) ?? {};
  } catch (e) {
    return fail(`The base has an error: ${(e.reason ?? e.message).split('\n')[0]}`);
  }
  if (!isMap(base)) fail('The base must have lines of `name: value`.');
  const views = listOf(base.views).filter(isMap);
  return { ...base, views: views.length ? views : [{ type: 'table', name: 'Table' }] };
}

// `view` is the name of a view, `sort` a column {id, isDown} that the reader picked, and `from` the note that shows the base, or the base itself.
// Gives {views, view, columns, rows, groups, total, sort, notices}, or {error} with the text for the reader.
export function runBase(index, text, { view: wanted = '', sort: picked = null, from = '', max = 200, now = Date.now() } = {}) {
  const shown = { views: [], view: '' };
  try {
    const base = parseBase(text);
    shown.views = base.views.map((v, i) => cut(textOf(v.name) || `View ${i + 1}`));
    const at = wanted ? shown.views.findIndex((name) => name.toLowerCase() === wanted.toLowerCase()) : 0;
    if (at < 0) fail(`The base has no view “${cut(wanted)}”.`);
    shown.view = shown.views[at];
    return { ...shown, ...runView(index, base, base.views[at], { picked, from, max, now }) };
  } catch (e) {
    if (!(e instanceof BaseError)) throw e;
    return { ...shown, error: e.message };
  }
}

// Puts the ordered paths into groups [{value, paths}]. `keys` has the group key of each path, `values` the value of each key, and `order` the keys of a `groupOrder`.
function groupsOf(paths, { keys, values, order, isDown }) {
  const byKey = Map.groupBy(paths, (path) => keys.get(path));
  const groups = (order ?? [...values.keys()]).filter((key) => byKey.has(key)).map((key) => ({ value: values.get(key), rank: sortKey(values.get(key)), paths: byKey.get(key) }));
  return order ? groups : groups.sort((a, b) => compareKeys(a.rank, b.rank, isDown));
}

function runView(index, base, view, { picked, from, max, now }) {
  const kind = String(view.type ?? 'table');
  if (kind !== 'table') fail(`This view is of the type “${kind.slice(0, 40)}”. Hubsidian shows only tables.`);
  const run = { index, from, now, steps: 1000, until: performance.now() + MAX_MS };
  const tests = [compileFilter(base.filters), compileFilter(view.filters)];
  const notices = [];

  const names = isMap(base.properties) ? new Map(Object.entries(base.properties).map(([name, v]) => [idOf(name), v?.displayName])) : new Map();
  const titleOf = (id) => {
    const name = id.slice(id.indexOf('.') + 1);
    return cut(textOf(names.get(id)) || (id.startsWith('file.') ? (FILE_TITLES[name] ?? name) : name));
  };
  const order = listOf(view.order).map((name) => idOf(String(name)));
  const wanted = [...new Set(order.length ? order : ['file.name'])];
  const fields = wanted.map((id) => ({ id, name: titleOf(id), read: reader(id) }));
  const left = fields.filter(({ read }) => !read);
  const known = fields.filter(({ read }) => read);
  const columns = known.slice(0, MAX_COLUMNS);
  if (left.length) notices.push(`Not shown, because Hubsidian does not know them yet: ${namesOf(left)}.`);
  if (known.length > MAX_COLUMNS) notices.push(`The table shows the first ${MAX_COLUMNS} columns.`);
  if (!isEmpty(view.summaries)) notices.push('Hubsidian does not show the summaries of this table.');

  const limit = Number.isInteger(view.limit) && view.limit > 0 ? view.limit : Number.POSITIVE_INFINITY;
  const own = listOf(view.sort).filter(isMap).map(sortOf);
  const unknown = own.filter(({ read }) => !read);
  if (unknown.length) {
    if (limit < Number.POSITIVE_INFINITY) fail(`This view shows its first ${limit} files by “${namesOf(unknown)}”, and Hubsidian does not know that yet.`);
    notices.push(`Not sorted by “${namesOf(unknown)}”, because Hubsidian does not know that yet.`);
  }
  const group = isMap(view.groupBy) ? sortOf(view.groupBy) : null;
  if (group && !group.read) {
    if (view.groupOrder) fail(`This view shows some groups of “${namesOf([group])}”, and Hubsidian does not know that yet.`);
    notices.push(`Not grouped by “${namesOf([group])}”, because Hubsidian does not know that yet.`);
  }

  const found = [];
  for (const path of index.files) {
    spend(run);
    if (tests.every((test) => test(run, path))) found.push(path);
  }
  const sort = picked && columns.some(({ id }) => id === picked.id) ? { ...picked, read: reader(picked.id) } : null;
  const sorted = (paths, by) => {
    const known = by.filter(({ read }) => read);
    const rows = paths.map((path) => ({ path, name: baseName(path), keys: known.map(({ read }) => sortKey(read(run, path))) }));
    rows.sort((a, b) => {
      for (const [i, { isDown }] of known.entries()) {
        const n = compareKeys(a.keys[i], b.keys[i], isDown);
        if (n) return n;
      }
      return byName(a.name, b.name) || byName(a.path, b.path);
    });
    return rows.map(({ path }) => path);
  };
  let grouped = null;
  if (group?.read) {
    grouped = { keys: new Map(), values: new Map(), order: null, isDown: group.isDown };
    for (const path of found) {
      const value = weigh(run, group.read(run, path));
      const key = groupKey(value);
      grouped.keys.set(path, key);
      if (!grouped.values.has(key)) grouped.values.set(key, isEmpty(value) ? null : value);
    }
    if (view.groupOrder) grouped.order = [...new Set(listOf(view.groupOrder).map((raw) => groupKey(toValue(run, raw, run.from))))];
  }
  const kept = grouped?.order ? found.filter((path) => grouped.order.includes(grouped.keys.get(path))) : found;
  // The limit keeps the first files in the order of the view, also when the reader sorts by another column.
  let paths = limit < kept.length || !sort ? sorted(kept, own).slice(0, limit) : kept;
  if (sort) paths = sorted(paths, [sort]);
  let grouping = null;
  if (grouped) {
    const groups = groupsOf(paths, grouped);
    paths = groups.flatMap((g) => g.paths);
    let at = 0;
    const visible = groups.filter((g) => (at += g.paths.length) - g.paths.length < max);
    grouping = { groupedBy: titleOf(group.id), groups: visible.map((g) => ({ value: cellOf(g.value), total: g.paths.length })) };
  }

  const rows = paths.slice(0, max).map((path) => ({ path, cells: columns.map(({ id, read }) => (id === 'file.name' ? { path } : cellOf(read(run, path)))) }));
  const shown = sort ?? own[0];
  return { columns: columns.map(({ id, name }) => ({ id, name })), rows, ...grouping, total: paths.length, sort: shown ? { id: shown.id, isDown: shown.isDown } : null, notices };
}
