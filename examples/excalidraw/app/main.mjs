import { EXT, isDrawing } from '../plugin/plugins/excalidraw/lib/scene.mjs';
import { createRoot, Excalidraw, MainMenu, React } from '../vendor/entry.js';
import { answer, call, events } from './api.mjs';
import { createCursor } from './cursor.mjs';
import { openDrawing, readScene } from './drawing.mjs';
import { focusKeys, moveKeysIntoEditor, moveKeysOut, startKeys } from './keys.mjs';
import { draw, view } from './render.mjs';
import { currentTheme, onTheme } from './theme.mjs';

const VIEW_MS = 300;
const COPIED_MS = 1200;
const AGAIN_MS = 2000;
// The agent thinks between two commands, and the page hears nothing of that.
const GLOW_MS = 20_000;
const MAX_SHOWN = 100;
const NARROW = matchMedia('(max-width: 519px)');
// Room for the toolbar above the drawing and the zoom buttons below it.
const AROUND = { top: 90, bottom: 70, left: 30, right: 30 };
const h = React.createElement;
const $ = (id) => document.getElementById(id);
const store = {
  get: (key) => JSON.parse(sessionStorage.getItem(key)),
  set: (key, value) => sessionStorage.setItem(key, JSON.stringify(value)),
};
const viewKey = (path) => `view:${path}`;
const el = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

let drawing = null;
// The full path of the drawing that is open on the board.
let wanted = '';
let collection = { rev: -1, drawings: [] };
let opening = Promise.resolve();
const editorRoot = createRoot($('editor'));

function askLink(element, event) {
  event.preventDefault();
  const address = String(element.link ?? '');
  if (!/^(https?|mailto):/i.test(address)) return;
  const dialog = $('link');
  dialog.querySelector('code').textContent = address;
  dialog.returnValue = '';
  dialog.onclose = () => dialog.returnValue === 'open' && window.open(address, '_blank', 'noopener,noreferrer');
  dialog.showModal();
}

const { Export, SaveAsImage, SearchMenu, Help, ClearCanvas, ChangeCanvasBackground } = MainMenu.DefaultItems;
const menuItems = [SearchMenu, SaveAsImage, Export, ClearCanvas, MainMenu.Separator, Help, MainMenu.Separator, ChangeCanvasBackground];
const menu = h(MainMenu, null, ...menuItems.map((item) => h(item)));
// Excalidraw gives out its API before its container is on the page. A child of it mounts later.
const KeysField = () => React.useEffect(moveKeysIntoEditor, []) ?? null;
const EDITOR_PROPS = {
  UIOptions: { canvasActions: { loadScene: false, toggleTheme: false, export: { saveFileToDisk: true } } },
  aiEnabled: false,
  validateEmbeddable: false,
  renderEmbeddable: (element) => h('div', { className: 'embed' }, element.link),
  onLinkOpen: askLink,
};

// The canvas has no size while the tab is hidden, and Excalidraw then cannot fit a drawing to it.
function whenVisible(run) {
  const watcher = new ResizeObserver(() => {
    if (!$('editor').clientWidth) return;
    watcher.disconnect();
    requestAnimationFrame(run);
  });
  watcher.observe($('editor'));
}

function render() {
  if (!drawing) return editorRoot.render(null);
  const mine = drawing;
  const savedView = store.get(viewKey(mine.path));
  const fit = (shapes) => whenVisible(() => drawing === mine && mine.api.scrollToContent(shapes, { fitToContent: true, animate: false, canvasOffsets: AROUND }));
  editorRoot.render(
    h(
      Excalidraw,
      {
        ...EDITOR_PROPS,
        key: mine.id,
        theme: currentTheme(),
        initialData: { ...mine.initialData, appState: { ...mine.initialData.appState, ...savedView } },
        excalidrawAPI: (api) => (mine.api = api),
        // The first change comes when the shapes are in the editor. Its API is there earlier, with an empty canvas.
        onChange(elements) {
          if (drawing === mine && !mine.isStarted) {
            mine.isStarted = true;
            mine.start(mine.api, fit).then(() => (document.body.dataset.ready = mine.path));
            if (!savedView) fit();
          }
          mine.changed(elements);
        },
        onScrollChange(scrollX, scrollY, zoom) {
          if (isAgentHere()) cursor.show();
          clearTimeout(mine.viewTimer);
          mine.viewTimer = setTimeout(() => $('editor').clientWidth && store.set(viewKey(mine.path), { scrollX, scrollY, zoom }), VIEW_MS);
        },
      },
      menu,
      h(KeysField),
    ),
  );
}

function showStatus(text, isProblem = false) {
  $('state').textContent = text;
  $('state').title = isProblem ? text : '';
  $('state').classList.toggle('problem', isProblem);
}

function showMessage(text, more = '', button = null) {
  const [first, second] = $('message').querySelectorAll('p');
  first.textContent = text;
  second.textContent = more;
  const action = $('message').querySelector('button');
  action.hidden = !button;
  if (button) {
    action.textContent = button.text;
    action.onclick = button.run;
  }
  $('message').hidden = false;
}

const slashes = (path) => path.replaceAll('\\', '/');

// The name of a drawing, and its folder from the project on, or in full when it is elsewhere.
function placeIn(path) {
  const project = `${slashes(collection.project ?? '')}/`;
  const full = slashes(path);
  const isNear = project !== '/' && full.toLowerCase().startsWith(project.toLowerCase());
  const shown = isNear ? full.slice(project.length) : full;
  const cut = shown.lastIndexOf('/') + 1;
  return { name: shown.slice(cut, -EXT.length), folder: shown.slice(0, cut) };
}

function showNothingOpen() {
  if (collection.drawings.length) showMessage('No drawing is open.', 'Choose one in the list, or ask the agent to draw something.');
  else showMessage('No drawings yet.', 'Ask the agent to draw something, open a drawing of the project, or start with an empty canvas.', { text: 'New drawing', run: askName });
}

async function closeDrawing() {
  if (!drawing) return;
  await drawing.close();
  moveKeysOut();
  drawing = null;
  cursor.forget();
  delete document.body.dataset.ready;
  $('title').textContent = '';
  $('copy').hidden = true;
  showStatus('');
  render();
}

function open(path) {
  wanted = path;
  showGlow();
  opening = opening.then(showWanted).catch((e) => {
    console.error(e);
    showMessage('The page had an error.', e.message);
  });
}

async function showWanted() {
  const path = wanted;
  if (drawing?.path === path) return;
  await closeDrawing();
  if (path) await load(path);
  else showNothingOpen();
}

async function load(path) {
  const got = await call('GET', 'file', { path });
  if (path !== wanted) return;
  if (!got.ok) {
    if (got.status === 404) showMessage(`${path} is not there.`, 'It opens when the file is back. You can also choose another drawing, or take this one off the list.');
    else showMessage(`${path} cannot be read.`, got.status ? '' : 'The add-on does not answer.');
    return;
  }
  try {
    drawing = Object.assign(openDrawing(got, showStatus, agent), { id: crypto.randomUUID() });
  } catch (e) {
    return showMessage(`${got.path} is not a drawing that the page can show.`, `${e.message}. The page does not change the file.`);
  }
  $('message').hidden = true;
  $('title').textContent = placeIn(got.path).name;
  $('copy').hidden = false;
  $('title').title = got.path;
  showStatus('Saved');
  render();
}

// The Clipboard API needs a permission that a frame can lack.
async function copyText(text) {
  if (await navigator.clipboard?.writeText(text).then(() => true, () => false)) return true;
  const area = el('textarea', { value: text, className: 'offscreen' });
  document.body.append(area);
  area.select();
  const isDone = document.execCommand('copy');
  area.remove();
  return isDone;
}

const icon = (name) => $(`icon-${name}`).content.cloneNode(true);

function copyButton(pathOf) {
  const button = el('button', { className: 'tool copy', title: 'Copy the full path', ariaLabel: 'Copy the full path' }, icon('copy'));
  button.onclick = async () => {
    if (!(await copyText(pathOf()))) return showStatus('The path could not be copied', true);
    button.replaceChildren(icon('check'));
    button.classList.add('done');
    clearTimeout(button.timer);
    button.timer = setTimeout(() => {
      button.replaceChildren(icon('copy'));
      button.classList.remove('done');
    }, COPIED_MS);
  };
  return button;
}

// The board keeps the list and the open drawing. An answer can come after a newer one.
async function ask(method, route, params) {
  const got = await call(method, route, params);
  if (got.ok && got.rev >= collection.rev) showCollection(got);
  return got;
}

const WHY = {
  0: 'The add-on does not answer',
  403: 'This is not a path to a drawing',
  404: 'There is no such file',
  409: 'A drawing with this name is there already',
  502: 'The board did not keep this change',
};
const whyNot = ({ status }) => WHY[status] ?? 'The add-on had an error';

async function choose(path) {
  if (NARROW.matches) showSide(false);
  const got = await ask('POST', 'open', { path });
  if (!got.ok) showStatus(whyNot(got), true);
  return got;
}

async function drop(path) {
  const got = await ask('POST', 'drop', { path });
  if (!got.ok) showStatus(whyNot(got), true);
}

function rowOf({ path, isNew, isMissing }) {
  const { name, folder } = placeIn(path);
  const main = el('button', { className: 'main', title: path, onclick: () => choose(path) }, el('span', { className: 'name' }, name), el('small', { className: 'muted' }, isMissing ? 'The file is not there' : folder));
  if (isNew) main.firstChild.append(el('span', { className: 'new' }, 'new'));
  const remove = el('button', { className: 'tool', title: 'Take off the list. The file stays.', ariaLabel: `Take ${name} off the list`, onclick: () => drop(path) }, icon('drop'));
  const row = el('div', { className: 'row' }, main, copyButton(() => path), remove);
  row.dataset.path = path;
  row.classList.toggle('missing', isMissing);
  if (path === collection.open) main.setAttribute('aria-current', 'true');
  return row;
}

function showCollection(next) {
  const rows = ({ drawings, open }) => JSON.stringify([drawings, open]);
  const isSame = rows(next) === rows(collection);
  collection = next;
  // New rows would take the focus and the check mark of a copy away.
  if (!isSame) $('list').replaceChildren(...next.drawings.map(rowOf));
  $('new').hidden = !next.folder;
  if ((next.open ?? '') !== wanted) open(next.open ?? '');
  else if (!wanted) showNothingOpen();
}

async function loadCollection() {
  const got = await ask('GET', 'collection');
  if (got.ok) return;
  if (!drawing) showMessage('The list of drawings cannot be read.', got.status === 502 ? 'The board does not answer, or it has an older version of this add-on.' : whyNot(got));
  clearTimeout(loadCollection.timer);
  loadCollection.timer = setTimeout(loadCollection, AGAIN_MS);
}

function showSide(on) {
  document.body.classList.toggle('no-side', !on);
  $('menu').setAttribute('aria-expanded', String(on));
}

const nameField = $('name').querySelector('input');
const nameHint = $('name').querySelector('p');

async function askName() {
  showSide(true);
  $('name').hidden = false;
  nameHint.textContent = `Goes in ${placeIn(`${collection.folder}/x${EXT}`).folder.slice(0, -1)}. For another place, give a full path.`;
  const { name = '' } = await call('GET', 'name');
  nameField.value = name;
  // After this click the helper gives the focus to its own field.
  setTimeout(() => {
    nameField.focus();
    nameField.select();
  });
}

function closeName() {
  $('name').hidden = true;
  focusKeys();
}

const unquoted = (text) => text.trim().replace(/^"(.*)"$/, '$1');

async function createDrawing(e) {
  e.preventDefault();
  const name = unquoted(nameField.value);
  if (!name) return;
  const made = await ask('POST', 'file', { path: isDrawing(name) ? name : name + EXT });
  if (made.ok) closeName();
  else nameHint.textContent = `${whyNot(made)}.`;
}

const findField = $('find').querySelector('input');
const findHint = $('find').querySelector('p');
let found = [];

// Each word must be in the path.
function showFound() {
  const text = unquoted(findField.value);
  const isPath = /^([a-z]:[\\/]|[\\/])/i.test(text);
  const words = slashes(text).toLowerCase().split(/\s+/);
  const matching = isPath ? [text] : found.filter((path) => words.every((word) => slashes(path).slice(slashes(collection.project ?? '').length).toLowerCase().includes(word)));
  const options = matching.slice(0, MAX_SHOWN).map((path, n) => {
    const { name, folder } = placeIn(path);
    const parts = isPath ? ['Open this path'] : [el('span', { className: 'name' }, name), el('small', { className: 'muted' }, folder)];
    const option = el('li', { id: `found-${n}`, role: 'option', title: path, onclick: () => pick(path) }, ...parts);
    option.dataset.path = path;
    return option;
  });
  $('found').replaceChildren(...options);
  if (matching.length > MAX_SHOWN) findHint.textContent = `${MAX_SHOWN} of ${matching.length} drawings. Type more to find the others.`;
  else findHint.textContent = matching.length ? 'Enter opens the marked one.' : 'No drawing has this in its path. You can paste a full path.';
  mark(options[0]);
}

function mark(option) {
  $('found').querySelector('[aria-selected]')?.removeAttribute('aria-selected');
  option?.setAttribute('aria-selected', 'true');
  option?.scrollIntoView({ block: 'nearest' });
  if (option) findField.setAttribute('aria-activedescendant', option.id);
  else findField.removeAttribute('aria-activedescendant');
}

async function pick(path) {
  const got = await choose(path);
  if (got.ok) $('find').close();
  else findHint.textContent = `${whyNot(got)}.`;
}

function findKey(e) {
  const marked = $('found').querySelector('[aria-selected]');
  const next = { ArrowDown: marked?.nextElementSibling, ArrowUp: marked?.previousElementSibling };
  if (e.key in next) {
    e.preventDefault();
    if (next[e.key]) mark(next[e.key]);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (marked) pick(marked.dataset.path);
  }
}

async function askOpen() {
  found = [];
  findField.value = '';
  $('found').replaceChildren();
  findHint.textContent = 'Searching the project…';
  $('find').showModal();
  setTimeout(() => findField.focus());
  const got = await call('GET', 'search');
  found = got.files ?? [];
  showFound();
  if (got.more) findHint.textContent = `The project is large, so only ${found.length} drawings were found. You can paste a full path.`;
  else if (!got.ok) findHint.textContent = 'The search failed. You can paste a full path.';
}

async function sceneOf(path) {
  if (!drawing?.isStarted || drawing.path !== path) return readScene(path);
  // The agent can ask right after it wrote the file, before the page heard of it.
  await drawing.sync();
  return drawing.scene();
}

async function doJob({ id, kind, path, ids, replace, ...what }) {
  try {
    if (kind === 'view') {
      const scene = await sceneOf(path);
      if (!scene) throw new Error(`There is no drawing ${path}`);
      const { png, missing } = await view(scene, ids);
      await answer(id, png, missing);
    } else {
      const old = replace ? null : await readScene(path);
      await answer(id, await draw(what, old?.elements ?? []));
    }
  } catch (e) {
    await answer(id, { error: e.message });
  }
}

let agentPath = '';
const cursor = createCursor($('cursor'), () => drawing?.api?.getAppState());
const isAgentHere = () => !!agentPath && agentPath === wanted;
const agent = { isHere: () => isAgentHere() && !document.hidden && $('editor').clientWidth > 0, goTo: cursor.goTo };

function showGlow() {
  $('agent').classList.toggle('on', isAgentHere());
  if (isAgentHere()) cursor.show();
}

function showAgent(path) {
  agentPath = path;
  showGlow();
  clearTimeout(showAgent.timer);
  if (path) showAgent.timer = setTimeout(showAgent, GLOW_MS, '');
}

function listen() {
  const source = events();
  const on = (type, fn) => source.addEventListener(type, (e) => fn(JSON.parse(e.data)));
  const retry = () => wanted && !drawing && open(wanted);
  // It opens again after the server was away, and then the page can have missed a change.
  source.onopen = () => {
    // A server without a board counts from 0 again.
    collection.rev = -1;
    loadCollection();
    drawing?.sync();
    retry();
  };
  on('collection', loadCollection);
  on('changed', ({ path, hash }) => (path === drawing?.path ? drawing.sync(hash) : retry()));
  on('agent', ({ path }) => showAgent(path));
  on('job', doJob);
}

function start() {
  startKeys();
  const showSideIfRoom = () => showSide(!NARROW.matches && (store.get('side') ?? true));
  showSideIfRoom();
  NARROW.onchange = showSideIfRoom;
  $('title').after(Object.assign(copyButton(() => drawing.path), { id: 'copy', hidden: true }));
  $('open').onclick = askOpen;
  findField.oninput = showFound;
  findField.onkeydown = findKey;
  $('find').onclose = focusKeys;
  $('new').onclick = askName;
  $('name').onsubmit = createDrawing;
  nameField.onkeydown = (e) => {
    if (e.key === 'Escape') closeName();
  };
  $('menu').onclick = () => {
    const on = document.body.classList.contains('no-side');
    showSide(on);
    if (!NARROW.matches) store.set('side', on);
  };
  onTheme(render);
  const leave = () => drawing?.flush({ isLeaving: true });
  addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => document.hidden && leave());

  globalThis.CckAddon.connect();
  listen();
}
start();
