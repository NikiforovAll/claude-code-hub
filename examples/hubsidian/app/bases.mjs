// The table of a base: a `.base` file, an embed of one, or a `base` block in a note. The server runs the base, and the page draws it.
import { isNote, noteName } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { esc } from '../plugin/plugins/hubsidian/lib/text.mjs';
import { get } from './api.mjs';
import { attrs, tagLink } from './markdown.mjs';
import { toDom, value } from './page.mjs';
import { countText } from './rows.mjs';

const MAX_BASES = 10;
const MAX_TEXT = 10_000;
const STEPS = [200, 1000, 5000];

// What the reader picked in each table: {view, sort, step}, with `turn` for the last request and `json` for what is drawn.
const states = new WeakMap();
const stateOf = (box) => states.get(box) ?? states.set(box, { view: box.dataset.view ?? '', sort: null, step: 0, turn: 0, json: '' }).get(box);

const make = (tag, props) => Object.assign(document.createElement(tag), props);
const noticeEl = (text) => make('p', { className: 'notice', textContent: text });

function cellHtml(v, env) {
  if (Array.isArray(v)) return v.map((x) => cellHtml(x, env)).filter(Boolean).join(v[0]?.tag ? ' ' : ', ');
  if (v?.path) return `<a${attrs({ class: 'internal', href: '#', 'data-path': v.path })}>${esc(noteName(v.path))}</a>`;
  if (v?.tag) return tagLink(v.tag);
  return v === null || v === '' ? '' : value(v, env);
}

function groupHtml({ value: v, total }, { groupedBy, columns }, env) {
  return `<tr><th class="group" scope="rowgroup" colspan="${columns.length}"><div><span class="muted">${esc(groupedBy)}</span> ${cellHtml(v, env) || value(null)} <span class="muted">${total}</span></div></th></tr>`;
}

function tableEl(table, env) {
  const { columns, rows, groups, sort, view } = table;
  const cells = (row) => row.cells.map((v) => `<td>${cellHtml(v, { ...env, from: row.path })}</td>`).join('');
  const body = (list, head = '') => `<tbody>${head}${list.map((row) => `<tr>${cells(row)}</tr>`).join('')}</tbody>`;
  let at = 0;
  const bodies = groups ? groups.map((group) => body(rows.slice(at, (at += group.total)), groupHtml(group, table, env))).join('') : body(rows);
  const dom = toDom(`<table><thead><tr>${'<th scope="col"></th>'.repeat(columns.length)}</tr></thead>${bodies}</table>`, env);
  dom.querySelectorAll('thead th').forEach((th, i) => {
    const { id, name } = columns[i];
    const isSorted = sort?.id === id;
    if (isSorted) th.ariaSort = sort.isDown ? 'descending' : 'ascending';
    const button = make('button', { textContent: name, title: 'Sort by this column' });
    button.dataset.sort = id;
    th.append(button);
  });
  Object.assign(dom.firstElementChild, { role: 'region', ariaLabel: view });
  return dom;
}

const viewsEl = ({ views, view }) => {
  const el = make('div', { className: 'views', role: 'group', ariaLabel: 'View' });
  for (const name of views) {
    const button = make('button', { className: 'tool', textContent: name, ariaPressed: String(name === view) });
    button.dataset.pick = name;
    el.append(button);
  }
  return el;
};

function footEl({ rows, total }, step) {
  const el = make('p', { className: 'muted', textContent: countText(rows.length, total, 'file') });
  el.role = 'status';
  if (total > rows.length && step + 1 < STEPS.length) {
    const more = make('button', { className: 'btn', textContent: 'Show more' });
    more.dataset.more = '';
    el.append(more);
  }
  return el;
}

const FOCUS = ['sort', 'pick', 'more', 'path'];
// Draws the box again with the focus and the sideways scroll where they were.
function draw(box, table, env) {
  const at = box.contains(document.activeElement) ? document.activeElement.dataset : null;
  const left = box.querySelector('.table')?.scrollLeft ?? 0;
  const { views = [], error, notices = [] } = table;
  box.replaceChildren(
    ...(views.length > 1 ? [viewsEl(table)] : []),
    ...(error ? [noticeEl(error)] : [...notices.map(noticeEl), tableEl(table, env), footEl(table, stateOf(box).step)]),
  );
  const scroller = box.querySelector('.table');
  if (scroller) scroller.scrollLeft = left;
  const name = at && FOCUS.find((key) => at[key] !== undefined);
  if (name) (box.querySelector(`[data-${name}="${CSS.escape(at[name])}"]`) ?? scroller)?.focus({ preventScroll: true });
}

async function fill(box, resolve) {
  const state = stateOf(box);
  const turn = ++state.turn;
  const { base, text = '', from } = box.dataset;
  const source = base ? { path: base } : { text };
  const isLong = !base && encodeURIComponent(text).length > MAX_TEXT;
  const table = isLong
    ? { error: 'This base is too long for a note. Save it as a .base file.' }
    : await get('base', { ...source, from, view: state.view, max: STEPS[state.step], ...(state.sort && { sort: state.sort.id, down: Number(state.sort.isDown) }) }).catch(() => ({ error: 'The table cannot be read.' }));
  if (turn !== state.turn) return;
  const json = JSON.stringify(table);
  if (json === state.json) return;
  state.json = json;
  draw(box, table, { from, resolve });
}

// Fills the tables of the page one by one, also again after a change, and stops when the reader goes to another note.
export async function fillBases(page, resolve) {
  for (const [i, box] of [...page.querySelectorAll('.base')].entries()) {
    if (i >= MAX_BASES) box.replaceChildren(noticeEl(`A page shows at most ${MAX_BASES} tables.`));
    else await fill(box, resolve);
    if (!box.isConnected) return;
  }
}

// After the note is drawn again, a table that was there stays as it is, with what the reader picked.
export function keepBases(dom, page) {
  const keyOf = ({ dataset: { base, text, from, view } }) => JSON.stringify([base, text, from, view]);
  const old = Map.groupBy(page.querySelectorAll('.base'), keyOf);
  for (const box of dom.querySelectorAll('.base')) {
    const kept = old.get(keyOf(box))?.shift();
    if (!kept) continue;
    if (box.dataset.line) kept.dataset.line = box.dataset.line;
    box.replaceWith(kept);
  }
}

// The first press on a column sorts it up, the next one down, and the third gives the order of the base back.
function nextSort(sort, id) {
  if (sort?.id !== id) return { id, isDown: false };
  return sort.isDown ? null : { id, isDown: true };
}

export function pickInBase(button, resolve) {
  const box = button.closest('.base');
  const state = box && stateOf(box);
  if (!state) return false;
  const { sort, pick, more } = button.dataset;
  if (sort !== undefined) state.sort = nextSort(state.sort, sort);
  else if (pick !== undefined) Object.assign(state, { view: pick, sort: null, step: 0 });
  else if (more !== undefined) state.step++;
  else return false;
  fill(box, resolve);
  return true;
}
