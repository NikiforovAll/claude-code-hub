import { baseName, createResolver, dirName, findTarget, indexOf, isBase, isNote, noteName } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { isInTag, lettersOf, looseMatch, marksOf, marksOfNames, parseQuery } from '../plugin/plugins/hubsidian/lib/query.mjs';
import { esc, plural } from '../plugin/plugins/hubsidian/lib/text.mjs';
import { events, fileChanged, get, project, root, showList } from './api.mjs';
import { fillBases, keepBases, pickInBase } from './bases.mjs';
import { setVault, sharedVault } from './board.mjs';
import { setUpComments } from './comments.mjs';
import { copyText } from './copy.mjs';
import { setUpMap } from './map.mjs';
import { setUpMenu } from './menu.mjs';
import './obsidian.mjs';
import { setUpOutline } from './outline.mjs';
import { buildFile, buildNote, buildSource, drawDiagrams, fillQueries, playersIn, startPlayers } from './page.mjs';
import { setUpPanel, setUpRows } from './panel.mjs';
import { countText, hitsHtml, mark, moreText, rowHtml, snippet } from './rows.mjs';
import { createSeen, timeOf } from './seen.mjs';
import { memoryOf, read, rememberOpened, write } from './storage.mjs';
import { createTrail } from './trail.mjs';
import { notesIn, tagsOf, treeOf } from './tree.mjs';
import { pathIn, vaultId, vaultName } from './vault-path.mjs';

const $ = (id) => document.getElementById(id);
const main = $('main');
const page = $('note');
// The hidden field of CckAddon.keys() holds the focus while the user reads. In the note, Tab goes on from it to the links there.
const reader = document.querySelector('body > input[readonly]');
main.prepend(reader);
const toNote = () => reader.focus({ preventScroll: true });
$('vault').querySelector('summary').textContent = vaultName(root);
$('vault').querySelector('.path').textContent = root;
// The map is a step of the trail as a note is. No file of a vault has this path.
const MAP = '/map';
const TAB = `hubsidian-tab:${vaultId(root)}`;
const MAX_PLACES = 200;
const MAX_FOLDED = 200;
const MAX_RECENT = 10;
// As in the other tabs of the board.
const LINE = 60;
const HELD_MS = 150;
const COPIED_MS = 1500;

const MESSAGES = {
  root: 'The vault must be a full path.',
  network: 'Hubsidian does not open a vault on a network share.',
  folder: 'The folder of the vault is not there.',
  vault: 'This folder is not a vault. A vault has an <code>.obsidian</code> folder. The command <code>hubsidian.mjs new</code> makes one.',
  gone: 'The folder of the vault is gone.',
  offline: 'The Hubsidian server does not answer.',
};

let resolve = () => null;
let files = new Set();
let listJson = '';
let tree = treeOf([]);
let rowsByPath = new Map();
let tags = [];
let inTags = false;
let insideOf = () => '';
let open = null;
// The note that Up and Down go to, until it is open.
let aim = null;
let note = null;
let parts = new Set();
let showAll = false;
let inSource = false;
let tag = '';
let query = '';
let found = null;
// True while the focus is in the search field, or in the list below it since then.
let inSearch = false;
const headings = new Map();

const memory = memoryOf(root);
const kept = memory.read();
const seenNotes = createSeen(root);
const folded = new Set(kept.folded);
let recent = kept.recent ?? [];
const tab = read('sessionStorage', TAB) ?? {};
let source = tab.source === true;
const trail = createTrail(tab.trail);
const places = new Map(tab.places);
const saveTab = () => write('sessionStorage', TAB, { source, trail, places: [...places].slice(-MAX_PLACES) });

// Shows the message, the note or the map in the note area.
function showPart(name) {
  const had = [$('map'), $('about')].some((el) => el.contains(document.activeElement));
  for (const id of ['message', 'note', 'map']) $(id).hidden = id !== name;
  const onMap = name === 'map';
  $('about').hidden = !onMap;
  document.body.classList.toggle('on-map', onMap);
  if (onMap) $('open-map').setAttribute('aria-current', 'page');
  else $('open-map').removeAttribute('aria-current');
  if (had && !onMap) toNote();
  if (name === 'note') return;
  for (const id of ['source', 'headings', 'backlinks']) $(id).hidden = true;
  outline.draw([]);
}
function showMessage(html) {
  showPart('message');
  $('message').innerHTML = html;
}
const say = (text) => showMessage(`<p>${esc(text)}</p>`);
const fail = ({ code }) => showMessage(`<p>${MESSAGES[code] ?? 'The vault cannot be read.'}</p><p class="muted">${esc(root)}</p><button class="btn" id="retry">Try again</button> <button class="btn" data-unset>Choose another vault</button><p role="status"></p>`);

const hasTag = (row) => !tag || isInTag(row.tags, tag);

function markLoose(name, letters) {
  const at = new Set(looseMatch(name, letters));
  return [...name].map((c, i) => (at.has(i) ? `<b>${esc(c)}</b>` : esc(c))).join('');
}

const tagRows = (nodes) => `<ul>${nodes.map(({ name, path, count, inner }) => `<li><a href="#" class="row" data-tag="${esc(path)}" aria-label="${esc(path)}, ${plural(count, 'note')}" tabindex="-1"><span>${esc(name)}</span><small>${count}</small></a>${inner.length ? tagRows(inner) : ''}</li>`).join('')}</ul>`;

// The notes to show in place of the full list while the user is about to search.
const visited = () => (inSearch && !parseQuery(query).length && !tag ? recent.filter((path) => path !== open && rowsByPath.has(path)) : []);
// What the list shows: 'recent', 'tags' or 'notes'.
function viewOf() {
  if (visited().length) return 'recent';
  return inTags && !query && !tag && !inSearch ? 'tags' : 'notes';
}
// What the search and the tag leave: the matches by name, which come first, and a test for the notes in the folders.
function matches() {
  const hits = found && new Map(found.results.map((r) => [r.path, r]));
  const byName = (found?.results ?? []).filter((r) => r.byName).map((r) => rowsByPath.get(r.path)).filter((n) => n && hasTag(n));
  return { hits, byName, inFolder: (n) => hasTag(n) && (!hits || hits.get(n.path)?.byName === false) };
}
// From the data, because the rows of a closed folder are not in the page.
function pathsInOrder() {
  const { byName, inFolder } = matches();
  return [...byName, ...notesIn(tree.top).filter(inFolder)].map((n) => n.path);
}
const drawHint = () => ($('hint').hidden = !inSearch || parseQuery(query).length > 0);

function drawList() {
  const terms = parseQuery(query);
  const words = marksOf(terms);
  const letters = lettersOf(terms);
  const { hits, byName, inFolder } = matches();
  const view = viewOf();
  const filtered = !!hits || !!tag || view === 'recent';
  let count = 0;
  const noteRow = (n, { folder = false } = {}) => {
    const hit = hits?.get(n.path);
    const name = hit?.loose ? markLoose(n.name, letters) : mark(n.name, words);
    const context = hit?.text ? (hit.loose ? markLoose(hit.text, letters) : snippet(hit.text, words)) : folder ? esc(dirName(n.path)) : '';
    return rowHtml({ path: n.path, line: hit?.line, title: n.description, skip: true }, name, n.error ? 'cannot be read' : context);
  };
  const rowsHtml = (notes, options) => {
    count += notes.length;
    return notes.length ? `<ul>${notes.map((n) => noteRow(n, options)).join('')}</ul>` : '';
  };
  const sectionHtml = (level, title, inside) => `<section><div role="heading" aria-level="${level}">${title}</div>${inside}</section>`;
  // A list in its own order, not in folders.
  const listHtml = (title, notes) => {
    const inside = rowsHtml(notes, { folder: true });
    return inside && sectionHtml(1, `<span class="folder">${title}</span>`, inside);
  };
  insideOf = ({ notes, groups }) => rowsHtml(notes.filter(inFolder)) + groups.map(groupHtml).join('');
  const groupHtml = (group) => {
    const open = filtered || !folded.has(group.path);
    const inside = open ? insideOf(group) : '';
    if (open && !inside) return '';
    const title = filtered ? `<span class="folder">${esc(group.name)}</span>` : `<button class="folder" data-group="${esc(group.path)}" aria-expanded="${open}" tabindex="-1">${esc(group.name)}</button>`;
    return sectionHtml(group.depth + 1, title, `<div class="inside">${inside}</div>`);
  };
  const nav = $('list');
  const at = rows.hasFocus() ? rows.at()?.dataset : null;
  const top = nav.scrollTop;
  nav.classList.toggle('flat', filtered);
  if (view === 'tags') nav.innerHTML = tagRows(tags);
  else if (view === 'recent') nav.innerHTML = listHtml('Recent', visited().map((path) => rowsByPath.get(path)));
  else nav.innerHTML = listHtml('By name', byName) + insideOf(tree.top);
  nav.scrollTop = top;
  drawHint();
  $('view').hidden = !tags.length;
  for (const button of $('view').children) button.setAttribute('aria-pressed', (button.dataset.view === 'tags') === (view === 'tags'));
  $('filter').hidden = !tag;
  $('filter').innerHTML = tag ? `<button class="tag" title="Show all tags">#${esc(tag)} ×</button>` : '';
  $('found').textContent = !found && !tag ? '' : countText(count, found?.total > found?.results.length ? found.total : count);
  markRow();
  const same = at && (at.path ? rowOf(at.path) : folderOf(at.group));
  if (same) rows.setStop(same);
}

// Draws only what is inside the group, so the rest of the list keeps its place.
function setFold(button, closed) {
  const path = button.dataset.group;
  if (closed) folded.add(path);
  else folded.delete(path);
  memory.change({ folded: [...folded].filter((p) => tree.nodes.has(p)).slice(-MAX_FOLDED) });
  button.setAttribute('aria-expanded', !closed);
  button.closest('section').querySelector('.inside').innerHTML = closed ? '' : insideOf(tree.nodes.get(path));
}
function fold(button) {
  setFold(button, isOpenGroup(button));
  markRow({ scroll: false });
  rows.setStop(button);
}
function unfoldTo(path) {
  for (const group of tree.around.get(path) ?? []) {
    const button = folded.has(group) && folderOf(group);
    if (button) setFold(button, false);
  }
}

const isOpenGroup = (button) => button.getAttribute('aria-expanded') === 'true';
const rowOf = (path) => $('list').querySelector(`[data-path="${CSS.escape(path)}"]`);
const folderOf = (path) => $('list').querySelector(`[data-group="${CSS.escape(path)}"]`);
// Marks the open note, or the one that Up and Down go to, or the closed group that it is in.
function markRow({ scroll = true } = {}) {
  $('list').querySelector('[aria-current]')?.removeAttribute('aria-current');
  const path = aim ?? open;
  const closed = tree.around.get(path)?.find((group) => folded.has(group));
  const row = path && (rowOf(path) ?? (closed && folderOf(closed)));
  row?.setAttribute('aria-current', 'page');
  rows.setStop(row || null);
  if (row && scroll) row.scrollIntoView({ block: 'nearest' });
}

let searching = 0;
let searched = Promise.resolve();
const runSearch = () => (searched = searchNow());
async function searchNow() {
  const turn = ++searching;
  const next = parseQuery(query).length ? await get('search', { q: query }).catch(() => null) : null;
  if (turn !== searching) return;
  found = next;
  drawList();
}

// The elements of the note with their line in the file, without those of the notes embedded in it.
function* ownLines() {
  for (const el of inOwnNote(page, '[data-line]')) yield [Number(el.dataset.line), el];
}
const elementsOf = () => new Map(ownLines());

const outgoingHtml = ({ path, name }) => {
  if (path) return rowHtml({ path }, esc(name), esc(dirName(path)));
  return `<li><div class="row missing"><span>${esc(name)}</span><small>not in the vault</small></div></li>`;
};
// The links from and to the open note, below it.
async function drawLinks() {
  const path = open;
  const [incoming, outgoing] = await Promise.all(['backlinks', 'outgoing'].map((route) => get(route, { path }).catch(() => ({ total: 0, results: [] }))));
  if (path !== open) return;
  for (const [id, { total, results }, html] of [['incoming', incoming, hitsHtml(incoming.results)], ['outgoing', outgoing, outgoing.results.map(outgoingHtml).join('')]]) {
    $(id).hidden = !total;
    $(id).querySelector('b').textContent = total;
    $(id).querySelector('ul').innerHTML = html;
    $(id).querySelector('p').textContent = moreText(results.length, total);
  }
  $('mentions').hidden = !note || !!note.error;
  $('backlinks').hidden = page.hidden || [...$('backlinks').children].every((el) => el.hidden);
  if ($('mentions').open) await drawMentions();
}
// Reads the text of the whole vault, so it runs only while the section is open.
async function drawMentions() {
  const path = open;
  const found = await get('mentions', { path }).catch(() => null);
  if (path !== open || !$('mentions').open) return;
  const { total = 0, results = [] } = found ?? {};
  $('mentions').querySelector('ul').innerHTML = hitsHtml(results, note && marksOfNames(note));
  $('mentions').querySelector('p').textContent = !found ? 'The search did not work.' : moreText(results.length, total) || (total ? '' : 'None');
}
function closeMentions() {
  $('mentions').open = false;
  $('mentions').querySelector('ul').replaceChildren();
  $('mentions').querySelector('p').textContent = '';
}
$('mentions').addEventListener('toggle', () => $('mentions').open && drawMentions());

function lineEl(line) {
  let best = null;
  let at = 0;
  for (const [n, el] of ownLines()) if (n <= line && n >= at) [best, at] = [el, n];
  return best;
}

const targetOf = ({ sub, line }) => (sub ? findTarget(note, sub) : { line });
// The matches in a note, without those in the notes that are embedded in it.
const inOwnNote = (root, selector) => [...root.querySelectorAll(selector)].filter((el) => el.closest('[data-note]') === root);
function goTo(place) {
  const target = targetOf(place);
  const [block] = target?.block ? inOwnNote(page, `[data-block="${target.block}"]`) : [];
  const el = block ?? lineEl(target?.line);
  if (el) reveal(el);
}
function reveal(el) {
  for (let fold = el.closest('details'); fold; fold = fold.parentElement.closest('details')) fold.open = true;
  el.scrollIntoView({ block: 'start' });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

const blocksOf = () => [...(page.querySelector('.source') ?? page).children];

// The line of the file at the top of the pane, with a part of a line, and the way back to it. Both views use it.
function around(before) {
  let a = null;
  const edge = main.getBoundingClientRect().top;
  for (const [line, el] of ownLines()) {
    const at = { line, top: el.getBoundingClientRect().top - edge };
    if (before(at)) a = at;
    else if (a && at.line > a.line) return [a, at];
  }
  return [a, a];
}
function topLine() {
  if (!main.scrollTop) return 0;
  const [a, b] = around(({ top }) => top <= 0);
  return a ? a.line + (b.top > a.top ? (-a.top / (b.top - a.top)) * (b.line - a.line) : 0) : 0;
}
function scrollToLine(line) {
  const [a, b] = around((at) => at.line <= line);
  main.scrollTop = line && a ? main.scrollTop + a.top + (b.line > a.line ? ((line - a.line) / (b.line - a.line)) * (b.top - a.top) : 0) : 0;
}

function toggleSource() {
  if ($('source').hidden) return;
  source = !source;
  saveTab();
  redraw();
}

// Keeps where the reader is in the note, to come back to it later. The line fits both views and every width.
function leave() {
  const { scrollTop: top, scrollHeight: height, clientHeight } = main;
  if (!open || !$('message').hidden || !trail.current || !clientHeight) return;
  if (open === MAP) {
    trail.current.place = map.place();
    return;
  }
  const place = { line: topLine(), top, height, all: showAll };
  trail.current.place = place;
  places.delete(open);
  if (top) places.set(open, place);
}
function comeBack({ line, top }) {
  if (line) scrollToLine(line);
  else main.scrollTop = top;
}

// The way to another note that is still loading: {entry}. The next step back or forward counts from there.
let going = null;
const isThere = (path) => path === MAP || files.has(path);
const stepTo = (step, from) => trail.next(step, isThere, from);
function drawTrail() {
  for (const [id, step] of [['back', -1], ['forward', 1]]) {
    const button = $(id);
    const to = stepTo(step);
    button.setAttribute('aria-disabled', !to);
    button.title = `${button.ariaLabel}${to ? ` to ${to.path === MAP ? 'the map' : noteName(to.path)}` : ''} (${button.getAttribute('aria-keyshortcuts')})`;
  }
}
function travel(step) {
  const entry = stepTo(step, going?.entry ?? undefined);
  if (entry) navigate(entry.path, { entry });
}

// Up and Down. A held key only moves the aim, and the note opens where the key stops. Its first press opens a note at once,
// because nothing tells yet that the key will be held.
let settling = 0;
function walk(by, held) {
  const paths = pathsInOrder();
  const at = paths.indexOf(aim ?? open);
  const to = paths[at < 0 ? 0 : at + by];
  if (!to) return;
  clearTimeout(settling);
  aim = to;
  if (!held) return navigate(to, { walking: true });
  settling = setTimeout(() => navigate(to, { walking: true }), HELD_MS);
  markRow();
  drawWhere();
}
function stopWalk() {
  clearTimeout(settling);
  aim = null;
  markRow();
  if (open) drawWhere();
}

// Goes to a note, or to a place in the open one. `entry` is the step of the trail to go to; without it this is a new step,
// and all notes of a walk are one.
async function navigate(path, { sub = '', line = 0, entry = null, walking = false } = {}) {
  const here = path === open && $('message').hidden;
  if (aim && (here || !walking)) stopWalk();
  const to = here && note ? targetOf({ sub, line })?.line : 0;
  if (!here || (to && $('all') && to > Math.max(...elementsOf().keys()))) {
    const mine = { entry };
    going = mine;
    await openNote(path, { sub, line, entry, walking });
    if (going === mine) going = null;
    return;
  }
  if (going) opening++;
  going = null;
  if (!entry && !to) return;
  leave();
  if (entry) {
    trail.go(entry);
    if (entry.place) comeBack(entry.place);
  } else {
    trail.push(path);
    goTo({ sub, line: to });
  }
  drawTrail();
}

// What the reader sees at the top, to find it again after the note changed.
function place() {
  const top = main.getBoundingClientRect().top;
  const blocks = blocksOf();
  const at = blocks.findIndex((el) => el.getBoundingClientRect().bottom > top);
  return at < 0 || main.scrollTop === 0 ? null : { at, text: blocks[at].textContent, offset: blocks[at].getBoundingClientRect().top - top, scroll: main.scrollTop };
}
function restore(was) {
  if (!was) return;
  const blocks = blocksOf();
  let best = -1;
  blocks.forEach((el, i) => {
    if (el.textContent === was.text && (best < 0 || Math.abs(i - was.at) < Math.abs(best - was.at))) best = i;
  });
  if (best < 0) main.scrollTop = was.scroll;
  else main.scrollTop += blocks[best].getBoundingClientRect().top - main.getBoundingClientRect().top - was.offset;
}

// The searches and the tables of the note.
const fillBoxes = () => Promise.all([fillQueries(page), fillBases(page, resolve)]);

let opening = 0;
let shown = Promise.resolve();
const openNote = (path, options) => (shown = path === MAP ? showMap(options) : show(path, options));
// Draws the open note again, after any note that is on its way.
async function redraw(options) {
  for (let last = null; last !== shown; ) await (last = shown);
  if (open) return openNote(open, { keep: true, ...options });
}
async function showMap({ entry = null, keep = false } = {}) {
  const turn = ++opening;
  let data;
  try {
    data = await get('map');
  } catch (e) {
    if (turn === opening) fail(e);
    return;
  }
  if (turn !== opening) return;
  if (!keep) {
    leave();
    if (entry) trail.go(entry);
    else if (trail.current?.path !== MAP) trail.push(MAP);
  }
  const where = keep ? map.place() : trail.current.place;
  open = MAP;
  showPart('map');
  map.show(data, where);
  if (keep) return;
  note = null;
  parts = new Set();
  page.replaceChildren();
  delete page.dataset.note;
  $('obsidian').hidden = true;
  closeMentions();
  comments.mark();
  document.title = 'Map – Hubsidian';
  drawWhere();
  markRow();
  listPanel.leave();
  drawTrail();
  saveTab();
}
const look = () => note && !isHidden() && seenNotes.see({ path: note.path, time: timeOf(note) });
// `keep` is for the same note again: the reader stays at the same place.
async function show(path, { sub = '', line = 0, entry = null, keep = false, whole = false, walking = false } = {}) {
  const turn = ++opening;
  const target = !!sub || line > 0;
  const back = entry ? entry.place : keep || target ? null : places.get(path);
  const all = keep ? whole || showAll : target || back?.all === true;
  let next = null;
  let asSource = false;
  let built;
  try {
    if (isNote(path)) {
      next = await get('note', { path });
      if (turn !== opening) return;
      asSource = source && !next.error;
      built = asSource ? buildSource(next, { all }) : await buildNote(next, resolve, { all });
    } else built = { dom: buildFile(path, sub), parts: new Set([path]) };
  } catch (e) {
    if (turn !== opening) return;
    if (aim === path) stopWalk();
    fail(e);
    return;
  }
  if (turn !== opening) return;
  const switched = keep && asSource !== inSource;
  const top = switched ? topLine() : 0;
  const was = keep && !switched ? place() : null;
  if (keep) {
    const loaded = new Map([...page.querySelectorAll('img')].map((img) => [img.getAttribute('src'), img]));
    for (const img of built.dom.querySelectorAll('img')) {
      const old = loaded.get(img.getAttribute('src'));
      if (old && old.width === img.width) img.replaceWith(old);
    }
    keepBases(built.dom, page);
    const folds = [...page.querySelectorAll('details')];
    built.dom.querySelectorAll('details').forEach((el, i) => {
      if (folds[i]?.firstElementChild?.textContent === el.firstElementChild?.textContent) el.open = folds[i].open;
    });
  } else {
    leave();
    if (entry) trail.go(entry);
    else if (walking) trail.walk(path);
    else if (trail.current?.path !== path || (open && target)) trail.push(path);
    recent = [path, ...(memory.read().recent ?? recent).filter((p) => p !== path)].slice(0, MAX_RECENT);
    memory.change({ note: path, recent });
  }
  open = path;
  if (aim === path) aim = null;
  note = next;
  parts = built.parts;
  showAll = all;
  inSource = asSource;
  if (note) headings.set(path, note.headings);
  look();
  showPart('note');
  page.dataset.note = path;
  document.body.classList.toggle('wide', isBase(path));
  $('source').hidden = !note || !!note.error;
  $('source').setAttribute('aria-pressed', source);
  $('headings').hidden = !note;
  const players = keep ? playersIn(page) : undefined;
  page.replaceChildren(built.dom);
  startPlayers(page, players);
  if (switched) scrollToLine(top);
  else if (keep) restore(was);
  else main.scrollTop = 0;
  document.title = `${noteName(path)} – Hubsidian`;
  drawWhere();
  $('obsidian').dataset.obsidian = path;
  $('obsidian').hidden = false;
  if (!keep) {
    $('backlinks').hidden = true;
    closeMentions();
    if (walking) unfoldTo(path);
    markRow();
    listPanel.leave();
    if (target) goTo({ sub, line });
    else if (back) comeBack(back);
    drawTrail();
    saveTab();
  }
  // The name of the note is above its headings already.
  outline.draw(note?.headings.filter((h) => h.line !== built.titleLine) ?? []);
  comments.mark();
  const at = main.scrollTop;
  Promise.all([drawLinks(), fillBoxes()]).then(() => {
    if (back && turn === opening && main.scrollTop === at && main.scrollHeight === back.height) main.scrollTop = back.top;
  });
}

// The header names the note while its title is out of view.
const titleSeen = new IntersectionObserver((entries) => $('where').classList.toggle('scrolled', !entries.at(-1).isIntersecting), { root: main });
// The name of a note that Up and Down go to shows at once.
function drawWhere() {
  const path = aim ?? open;
  titleSeen.disconnect();
  if (path === MAP) {
    $('where').innerHTML = '<span>Map</span>';
    $('where').classList.remove('scrolled');
    return;
  }
  const dir = dirName(path);
  $('where').innerHTML = `${dir ? `<span>${esc(dir)}</span><i>/</i>` : ''}<b>${esc(noteName(path))}</b>`;
  if (aim) $('where').classList.add('scrolled');
  else titleSeen.observe(page.querySelector('.name') ?? page);
}

const headingAt = (path, line) => headings.get(path)?.findLast((h) => h.line <= line)?.text ?? '';

const rows = setUpRows($('list'), '.row, button.folder', 'Notes, use the arrow keys');
const listPanel = setUpPanel({ name: 'list', panel: $('side'), rest: reader, button: $('menu'), wide: '(min-width: 640px)', open: kept.list, remember: (list) => memory.change({ list }) });
let outline = null;
const outlinePanel = setUpPanel({ name: 'outline', panel: $('outline'), rest: reader, button: $('headings'), wide: '(min-width: 1200px)', open: kept.outline, remember: (outline) => memory.change({ outline }), onChange: () => outline?.draw() });
outline = setUpOutline({
  panel: $('outline'),
  main,
  isOpen: outlinePanel.isOpen,
  elementsOf,
  async go(line) {
    await navigate(open, { line });
    outlinePanel.leave();
  },
});

const map = setUpMap({ main, map: $('map'), details: $('about'), vault: vaultName(root), seen: seenNotes, open: (path) => navigate(path) });
$('open-map').addEventListener('click', () => {
  toNote();
  navigate(MAP);
  listPanel.leave();
});
// Another tab can mark notes as seen while nobody sees this one.
let isStale = false;
function redrawMap() {
  if (!isStale || isHidden()) return;
  isStale = false;
  if (!$('map').hidden) map.redraw();
}
addEventListener('storage', ({ key }) => {
  if (key !== seenNotes.key) return;
  isStale = seenNotes.load();
  redrawMap();
});

async function updateList(rows) {
  const next = await rows;
  if (!next) return;
  const json = JSON.stringify(next);
  const same = json === listJson;
  listJson = json;
  if (!same) {
    tree = treeOf(next);
    rowsByPath = new Map(next.flatMap(({ notes }) => notes.map((n) => [n.path, n])));
    tags = tagsOf(rowsByPath.values());
  }
  if (query) await runSearch();
  else if (!same) drawList();
}

async function updateNote({ changed, moved }, rows) {
  await shown;
  if (!open) {
    const first = [trail.current?.path, kept.note].find(isThere) || indexOf(resolve) || (await rows)?.[0]?.notes[0]?.path;
    return first ? openNote(first) : say('The vault has no notes yet.');
  }
  if (moved) comments.mark();
  if (!isThere(open)) return say(`“${baseName(open)}” is no longer in the vault. It was removed or renamed.`);
  if (open === MAP) return (moved || $('map').hidden || changed.some(isNote)) && redraw();
  if (moved || page.hidden || changed.some((path) => parts.has(path) || !isNote(path))) return redraw();
  return Promise.all([drawLinks(), fillBoxes()]);
}

async function update({ changed, moved }) {
  for (const path of changed) if (!isNote(path)) fileChanged(path);
  if (moved) {
    try {
      files = new Set(await get('files'));
    } catch (e) {
      return fail(e);
    }
    resolve = createResolver(files);
    seenNotes.keepOnly(files);
    drawTrail();
  }
  const rows = get('list').catch(() => null);
  await Promise.all([updateNote({ changed, moved }, rows), updateList(rows)]);
}

// In a pane that the board hides, `document.hidden` stays false and only the layout is gone.
const isHidden = () => document.hidden || !main.clientHeight;
// Changes that arrive during an update, or while nobody sees the page, are taken together in the next one.
let waiting = null;
let updating = false;
async function refresh({ changed = [], moved = true } = {}) {
  waiting = { changed: [...new Set([...(waiting?.changed ?? []), ...changed])], moved: moved || !!waiting?.moved };
  const later = () => open && isHidden();
  if (updating || later()) return;
  updating = true;
  while (waiting && !later()) {
    const next = waiting;
    waiting = null;
    await update(next).catch(() => {});
  }
  updating = false;
}

function catchUp() {
  look();
  redrawMap();
  if (waiting) refresh({ moved: false });
}
document.addEventListener('visibilitychange', catchUp);
new IntersectionObserver(catchUp).observe(main);

const comments = setUpComments({ openNote: (path, line) => navigate(path, { line }), headingAt, toNote, hasNote: (path) => !files.size || files.has(path) });

function listen() {
  const source = events();
  let first = true;
  source.onopen = () => {
    if (first) rememberOpened(project, root);
    else refresh();
    first = false;
  };
  source.onmessage = (e) => {
    const event = JSON.parse(e.data);
    if (!event.gone) return refresh(event);
    source.close();
    fail({ code: 'gone' });
  };
  return source;
}
let stream = listen();

// The list has the vault of the project, so it opens over the one in use. Without one, the session goes back to no vault.
async function chooseVault(button) {
  // Again, because another session of the project can have opened its vault since.
  if (stream.readyState === EventSource.OPEN) rememberOpened(project, root);
  const { error, same } = sharedVault() ? { same: true } : await setVault('');
  if (same) showList(true);
  else button.nextElementSibling.textContent = error ?? '';
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a, button, .internal-link[data-path]');
  if (!a) return;
  if (pickInBase(a, resolve)) return;
  if (a.id === 'retry') {
    stream.close();
    stream = listen();
    refresh();
  } else if (a.dataset.unset !== undefined) chooseVault(a);
  else if (a.dataset.noteRef || a.dataset.noteUse) {
    e.preventDefault();
    const { noteRef, noteUse } = a.dataset;
    reveal(inOwnNote(a.closest('[data-note]'), noteRef ? `[data-note-text="${noteRef}"]` : `[data-note-ref="${noteUse}"]`)[0]);
  } else if (a.id === 'all') redraw({ whole: true });
  else if (a.dataset.tag !== undefined || a.closest('#filter')) {
    e.preventDefault();
    tag = a.dataset.tag ?? '';
    inTags = false;
    drawList();
    if (!tag || a.matches('.row')) rows.focusStop();
    else listPanel.set(true);
  } else if (a.dataset.view) showView(a.dataset.view);
  else if (a.dataset.group !== undefined) {
    fold(a);
    rows.focus(a);
  }
  else if (a.dataset.path !== undefined) {
    e.preventDefault();
    const { path, sub } = a.dataset;
    toNote();
    navigate(path, { sub, line: Number(a.dataset.line) || 0 });
    listPanel.leave();
  } else if (a.getAttribute('href') === '#') e.preventDefault();
});
$('source').addEventListener('click', toggleSource);
let copied = 0;
$('copy-vault').addEventListener('click', async () => {
  const status = $('vault').querySelector('[role=status]');
  status.textContent = (await copyText(root)) ? 'Copied' : 'Not copied';
  clearTimeout(copied);
  copied = setTimeout(() => { status.textContent = ''; }, COPIED_MS);
});
setUpMenu({
  menu: $('rowmenu'),
  list: $('side'),
  rowAt: (e) => rows.rowOf(e)?.closest('[data-path]'),
  pathOf: (row) => pathIn(root, row.dataset.path),
  onClose: (row, byKey) => (byKey && row.isConnected ? rows.focus(row) : toNote()),
});
$('back').addEventListener('click', () => travel(-1));
$('forward').addEventListener('click', () => travel(1));
const focusSearch = () => $('search').focus();
function toggleList() {
  listPanel.set(!listPanel.isOpen());
  if (listPanel.isOpen()) (rows.at() ? rows.focusStop : focusSearch)();
  else toNote();
}
function toggleOutline() {
  if ($('headings').hidden) return;
  outlinePanel.set(!outlinePanel.isOpen());
  if (outlinePanel.isOver()) outline.focus();
}
$('menu').addEventListener('click', toggleList);
$('headings').addEventListener('click', toggleOutline);
// After a mouse click CckAddon.keys() moves the focus to its own field, also from the field of a list.
document.addEventListener('click', (e) => (rows.hasFocus() || outline.hasFocus() || map.hasFocus()) && e.stopPropagation());

function clearSearch() {
  $('search').value = '';
  $('search').dispatchEvent(new Event('input'));
}
// A click on Notes or Tags also ends a search and a filter.
function showView(view) {
  inTags = view === 'tags';
  inSearch = false;
  tag = '';
  if (query) clearSearch();
  found = null;
  drawList();
}
function setInSearch(yes) {
  if (yes === inSearch) return;
  const before = viewOf();
  inSearch = yes;
  if (before !== viewOf()) drawList();
  else drawHint();
}
document.addEventListener('focusin', ({ target }) => setInSearch(target.id === 'search' || (inSearch && $('side').contains(target))));
// Escape goes from the empty field to the open note in the full list.
function leaveSearch() {
  if (!query) setInSearch(false);
  rows.focusStop();
}
let typing = 0;
// Enter can come before the search for the last letter ran.
async function openFirst() {
  clearTimeout(typing);
  runSearch();
  for (let last = null; last !== searched; ) await (last = searched);
  $('list').querySelector('.row')?.click();
}
$('search').addEventListener('input', (e) => {
  query = e.target.value.trim();
  clearTimeout(typing);
  typing = setTimeout(runSearch, 80);
});

$('side').addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const row = rows.hasFocus() ? rows.at() : null;
  if (e.target.id === 'search') {
    if (e.key === 'ArrowDown') rows.focusFirst();
    else if (e.key === 'Enter') openFirst();
    else if (e.key === 'Escape' && e.target.value) {
      clearSearch();
      e.stopPropagation();
    } else if (e.key === 'Escape' && !listPanel.isOver()) {
      leaveSearch();
      e.stopPropagation();
    } else return;
  } else if (!row) return;
  else if (row.dataset.group !== undefined && e.key === (isOpenGroup(row) ? 'ArrowLeft' : 'ArrowRight')) fold(row);
  else if (e.key === 'ArrowLeft') rows.focus(row.closest('.inside')?.previousElementSibling.querySelector('button'));
  else return;
  e.preventDefault();
});
function escape() {
  if (rows.hasFocus() && query) return clearSearch();
  if (!$('map').hidden && !listPanel.isOver() && !$('side').contains(document.activeElement) && map.clear()) return;
  listPanel.leave();
  outlinePanel.leave();
  if (document.activeElement === document.body || rows.hasFocus() || outline.hasFocus() || map.hasFocus()) toNote();
}
// Vimium takes Escape in a text field, and only removes the focus.
let pressed = false;
addEventListener('pointerdown', () => (pressed = true), true);
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => (pressed = false), true);
for (const [panel, next] of [[$('side'), () => (query ? clearSearch() : escape())], [$('outline'), escape], [$('map'), escape]]) {
  panel.addEventListener('focusout', (e) => {
    if (e.relatedTarget || pressed || e.target.localName !== 'input') return;
    const wasSearch = e.target.id === 'search';
    setTimeout(() => {
      if (!document.hasFocus() || document.activeElement !== document.body) return;
      if (wasSearch) return leaveSearch();
      next();
      if (document.activeElement === document.body) rows.focusStop();
    });
  });
}

// These keys are free in Vimium, which takes most other letters before the page.
const KEYS = {
  '/': () => {
    listPanel.set(true);
    focusSearch();
  },
  s: toggleSource,
  q: toggleList,
  e: toggleOutline,
  ',': () => travel(-1),
  '.': () => travel(1),
};
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (KEYS[e.key] && !e.target.closest('input:not([readonly]), textarea')) {
    e.preventDefault();
    if (!e.repeat) KEYS[e.key]();
  } else if (e.key === 'Escape') escape();
  else if (e.key === 'Enter' && e.target.matches('.internal-link[data-path]')) e.target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
});
// What scrolls or plays by itself keeps its keys. The Source view is the note itself.
const OWN_KEYS = 'pre:not(.source), .table, .diagram, .math, audio, video';
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
  const onMap = !$('map').hidden;
  const step = { ArrowDown: 1, ArrowUp: -1, ...(onMap && { ArrowRight: 1, ArrowLeft: -1 }) }[e.key];
  const by = { j: LINE, k: -LINE }[e.key];
  const inNote = e.target === document.body || (main.contains(e.target) && !e.target.closest(OWN_KEYS));
  if (!inNote || !(step || by) || e.defaultPrevented) return;
  e.preventDefault();
  if (by) return main.scrollBy({ top: by });
  if (onMap) return map.focus();
  toNote();
  walk(step, e.repeat);
});
// The back and forward buttons of a mouse.
addEventListener('mouseup', (e) => {
  if (e.button !== 3 && e.button !== 4) return;
  e.preventDefault();
  travel(e.button === 3 ? -1 : 1);
});
main.addEventListener('pointerdown', () => {
  listPanel.leave();
  outlinePanel.leave();
});
addEventListener('pagehide', () => {
  leave();
  saveTab();
});
addEventListener('theme', () => drawDiagrams(page, { resolve, from: open }));

refresh();
