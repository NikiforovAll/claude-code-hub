// The map of the vault: the changed notes on top, and a tile for every note below.
import { dirName } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { esc, plural } from '../plugin/plugins/hubsidian/lib/text.mjs';
import { setUpRows } from './panel.mjs';
import { moreText } from './rows.mjs';
import { whenText } from './seen.mjs';
import { groupsIn, treeOf } from './tree.mjs';

const MAX_CHANGED = 50;
const MAX_LINKS = 100;
const MANY_CHANGED = 8;
// The keys of the list move between its items, so Tab skips them.
const IN_LIST = ' tabindex="-1" aria-pressed="false"';

// The notes that link to each note, as a map from path to paths.
export function incomingOf(notes) {
  const incoming = new Map();
  for (const { path, links } of notes) {
    for (const to of links) {
      if (!incoming.has(to)) incoming.set(to, []);
      incoming.get(to).push(path);
    }
  }
  return incoming;
}

// The item that an arrow key goes to. `boxOf(i)` gives the {left, right, top, bottom} of an item. They are in lines, in order.
export function nextInLines(key, count, at, boxOf) {
  const side = { ArrowRight: 1, ArrowLeft: -1, Home: -1e9, End: 1e9 }[key];
  if (side) return at + side;
  const by = { ArrowDown: 1, ArrowUp: -1 }[key];
  if (!by || at < 0) return by && 0;
  const from = boxOf(at);
  const middle = (from.left + from.right) / 2;
  let best = at;
  let line = null;
  let distance = Infinity;
  for (let i = at + by; i >= 0 && i < count; i += by) {
    const box = boxOf(i);
    if (by > 0 ? box.top < from.bottom : box.bottom > from.top) continue;
    line ??= box.top;
    if (Math.abs(box.top - line) > 1) break;
    const away = Math.max(box.left - middle, middle - box.right, 0);
    if (away < distance) [best, distance] = [i, away];
  }
  return best;
}

// `seen` is what createSeen gives, and `open(path)` shows a note.
export function setUpMap({ main, map, details, vault, seen, open }) {
  const list = map.querySelector('#items');
  const rows = setUpRows(list, '[data-item]', 'Map of the notes, use the arrow keys', (key, all, at) => nextInLines(key, all.length, at, (i) => all[i].getBoundingClientRect()));
  let groups = [];
  let notes = new Map();
  let incoming = new Map();
  let changed = new Set();
  let items = new Map();
  let lit = [];
  let picked = null;
  let detailsHtml = '';
  let groupsHtml = '';

  const mutedHtml = (text) => text && `<p class="muted">${text}</p>`;
  const tile = ({ path, name }, more) => `<button class="tile${changed.has(path) ? ' changed' : ''}" data-item="${esc(path)}" title="${esc(name)}"${more}${changed.has(path) ? ` aria-label="${esc(name)}, changed"` : ''}>${esc(name)}</button>`;
  const changedRow = ({ path, name, description, time }) => `<li><button class="row change" data-item="${esc(path)}"${IN_LIST}><time>${esc(whenText(time))}</time><span><b>${esc(name)}</b> <small>${esc(description || dirName(path))}</small></span></button></li>`;
  const tilesOf = (list, more = '', kind = '') => `<ul class="tiles ${kind}">${list.map((n) => `<li>${tile(n, more)}</li>`).join('')}</ul>`;
  const groupHtml = ({ path, notes }) => `<section><h2>${esc(path || vault)} <small>${notes.length}</small></h2>${tilesOf(notes, IN_LIST)}</section>`;

  function linksHtml(title, paths, kind) {
    if (!paths.length) return '';
    return `<h3>${title} <small>${paths.length}</small></h3>${tilesOf(paths.slice(0, MAX_LINKS).map((path) => notes.get(path)), '', kind)}${mutedHtml(moreText(MAX_LINKS, paths.length))}`;
  }
  const outgoingOf = (path) => notes.get(path).links.filter((to) => notes.has(to));
  const incomingTo = (path) => incoming.get(path) ?? [];

  function drawDetails() {
    const note = notes.get(picked);
    const [to, from] = note ? [outgoingOf(picked), incomingTo(picked)] : [[], []];
    const status = details.querySelector('[role=status]');
    status.textContent = note ? `Links to ${plural(to.length, 'note')}, linked from ${from.length}` : 'Select a note to see its links and open it.';
    details.querySelector('.about-note').hidden = !note;
    const html = note ? `${linksHtml('Links to', to)}${linksHtml('Linked from', from, 'links-here')}` : '';
    if (note) {
      details.querySelector('h2').textContent = note.name;
      details.querySelector('.description').textContent = note.description;
      details.querySelector('.when').textContent = [dirName(picked), changed.has(picked) && `Changed ${whenText(note.time)}`].filter(Boolean).join(' · ');
    }
    if (html === detailsHtml) return;
    detailsHtml = html;
    const focused = details.contains(document.activeElement) ? document.activeElement.dataset.item : null;
    const box = details.querySelector('.links');
    box.innerHTML = html;
    if (focused) (box.querySelector(`[data-item="${CSS.escape(focused)}"]`) ?? details.querySelector('.btn')).focus({ preventScroll: true });
  }

  function light() {
    for (const el of lit) {
      el.classList.remove('lit', 'links-here');
      el.setAttribute('aria-pressed', false);
    }
    const own = items.get(picked) ?? [];
    const to = new Set(picked && outgoingOf(picked));
    const from = picked ? incomingTo(picked).filter((path) => path !== picked && !to.has(path)) : [];
    const itemsOf = (paths) => [...paths].flatMap((path) => items.get(path) ?? []);
    const fromItems = itemsOf(from);
    lit = [...own, ...itemsOf(to), ...fromItems];
    for (const el of lit) el.classList.add('lit');
    for (const el of fromItems) el.classList.add('links-here');
    for (const el of own) el.setAttribute('aria-pressed', true);
    list.classList.toggle('picked', !!picked);
  }

  const tileOf = (path) => items.get(path)?.at(-1);
  function pick(path) {
    picked = path;
    light();
    drawDetails();
    if (path) details.scrollTop = 0;
  }

  // Where the user is, to find it again when the rows above changed.
  function place() {
    const edge = main.getBoundingClientRect();
    const anchor = main.scrollTop ? [...list.querySelectorAll('.tile')].find((el) => el.getBoundingClientRect().bottom > edge.top) : null;
    const at = anchor && anchor.getBoundingClientRect().top - edge.top;
    return { top: main.scrollTop, picked, ...(anchor && at < edge.height && { anchor: { path: anchor.dataset.item, at } }) };
  }
  function comeBack({ top, anchor }) {
    main.scrollTop = top;
    const el = anchor && tileOf(anchor.path);
    if (el) main.scrollTop += el.getBoundingClientRect().top - main.getBoundingClientRect().top - anchor.at;
  }

  function draw(where = { top: 0, picked: null }) {
    const stop = rows.at()?.dataset.item;
    const all = [...notes.values()];
    const news = seen.changed(all);
    changed = new Set(news.map((n) => n.path));
    map.querySelector('h1').textContent = news.length ? `${news.length} of ${plural(all.length, 'note')} changed` : 'Nothing new';
    map.querySelector('#see-all').hidden = !news.length;
    const [top, below] = list.children;
    top.innerHTML = news.length
      ? `<ul class="changes${news.length > MANY_CHANGED ? ' many' : ''}">${news.slice(0, MAX_CHANGED).map(changedRow).join('')}</ul>${mutedHtml(moreText(MAX_CHANGED, news.length))}`
      : mutedHtml(all.length ? 'You have seen every note.' : 'The vault has no notes yet.');
    const html = groups.map(groupHtml).join('');
    if (html !== groupsHtml) below.innerHTML = groupsHtml = html;
    items = Map.groupBy(list.querySelectorAll('[data-item]'), (el) => el.dataset.item);
    pick(notes.has(where.picked) ? where.picked : null);
    rows.setStop(tileOf(picked) ?? tileOf(stop));
    comeBack(where);
  }

  function clear() {
    if (!picked) return false;
    const had = details.contains(document.activeElement);
    pick(null);
    if (had || document.activeElement === document.body) rows.focusStop();
    return true;
  }

  // The focus goes to the field of the list, so that Enter opens what a click selected. With a mouse nothing may move.
  function press(el, e) {
    const { item } = el.dataset;
    const inDetails = details.contains(el);
    if (item === picked && !inDetails) return open(item);
    pick(item);
    if (!inDetails) rows.focus(el, { scroll: !e.detail });
    else {
      const own = tileOf(item);
      rows.setStop(own);
      own.scrollIntoView({ block: 'nearest' });
      if (e.detail) rows.focus(own);
      else details.querySelector('.btn').focus();
    }
  }
  for (const el of [map, details]) {
    el.addEventListener('click', (e) => {
      const button = e.target.closest('button');
      if (button?.dataset.item) press(button, e);
      else if (button?.matches('.open')) open(picked);
      else if (button?.id === 'see-all') {
        seen.seeAll([...notes.values()]);
        draw(place());
        rows.focusStop();
      }
    });
  }

  return {
    // `data` is the answer of the server: the groups of the list, and for each note its time and the paths it links to.
    show(data, where) {
      groups = groupsIn(treeOf(data).top).filter((group) => group.notes.length);
      notes = new Map(groups.flatMap((group) => group.notes.map((n) => [n.path, n])));
      incoming = incomingOf(notes.values());
      draw(where);
    },
    redraw: () => draw(place()),
    place,
    clear,
    focus: rows.focusStop,
    hasFocus: rows.hasFocus,
  };
}
