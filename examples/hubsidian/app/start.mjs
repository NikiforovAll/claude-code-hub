import { esc } from '../plugin/plugins/hubsidian/lib/text.mjs';
import { get, inList, project, root, showList } from './api.mjs';
import { onSharedVault, setVault, sharedVault } from './board.mjs';
import { setUpRows } from './panel.mjs';
import { openedIn } from './storage.mjs';
import { groupVaults, nameIn, vaultId, vaultName } from './vault-path.mjs';

const start = document.getElementById('start');
document.getElementById('bar').hidden = true;
start.hidden = false;

const TELL = 'Tell the session which folder to open, or ask it to make a vault. A vault is a folder with an <code>.obsidian</code> folder in it.';
const MESSAGES = {
  root: 'The page does not know the project folder.',
  network: 'Hubsidian does not search a network share.',
  folder: 'The project folder is not there.',
  offline: 'The Hubsidian server does not answer.',
};

const MAX_ROWS = 5;
const row = (path, small) => `<li><button class="row" data-vault="${esc(path)}" title="${esc(path)}" tabindex="-1"><span>${esc(vaultName(path))}</span><small>${esc(small)}</small></button></li>`;

const listEl = (rows) => `<ul>${rows.join('')}</ul>`;

let last = null;
function render(search, before) {
  const hadFocus = last ? start.contains(document.activeElement) : inList;
  last = [search, before];
  const { error } = search;
  const shared = sharedVault();
  const { found, opened } = groupVaults({ found: search.found, opened: before, shared, max: MAX_ROWS });
  const hasOthers = Boolean(shared || opened.length);
  const any = hasOthers || found.length > 0;
  let intro = error;
  if (found.length) intro = `${hasOthers ? 'The' : 'In the'} project folder, and up to two levels below:`;
  else if (!error) intro = `${hasOthers ? 'No other vault' : 'There is none'} in the project folder, or up to two levels below:`;
  start.innerHTML = `<h1>${any ? 'Choose a vault' : 'No vault yet'}</h1>
    <div id="vaults">
      ${shared ? `<h2>The project’s vault</h2>${listEl([row(shared, nameIn(project, shared) ?? shared)])}` : ''}
      ${opened.length ? `<h2>Opened before</h2>${listEl(opened.map((path) => row(path, nameIn(project, path) ?? path)))}` : ''}
      ${hasOthers && found.length ? '<h2>In the project</h2>' : ''}
      <p class="muted">${intro} <span class="path">${esc(project)}</span></p>
      ${found.length ? listEl(found.map(({ path, inside }) => row(path, inside || 'The project folder'))) : ''}
    </div>
    <p class="muted">${any ? 'Not in the list? ' : ''}${TELL}</p>
    <button class="btn" id="again">Look again</button>${inList ? ` <button class="btn" id="return">Back to ${esc(vaultName(root))}</button>` : ''}
    <p id="result" role="status"></p>`;
  if (!any) return;
  const rows = setUpRows(start.querySelector('#vaults'), '.row', 'Vaults, use the arrow keys');
  rows.setStop();
  if (hadFocus) rows.focusStop();
}

// A vault opened before can be on a drive that does not answer. The vaults of the project do not wait for it.
const WAIT_MS = 1000;
let drawing = 0;
async function draw() {
  const turn = ++drawing;
  const remembered = openedIn(project);
  const search = get('vaults', { project }).then(
    (found) => ({ found }),
    ({ code }) => ({ found: [], error: MESSAGES[code] ?? 'The project folder cannot be read.' }),
  );
  const check = remembered.length ? get('opened', { path: remembered }).catch(() => []) : [];
  const late = new Promise((done) => setTimeout(done, WAIT_MS, null));
  const before = await Promise.race([check, late]);
  render(await search, before ?? []);
  if (before === null) Promise.all([search, check]).then(([found, opened]) => turn === drawing && opened.length && render(found, opened));
}

start.addEventListener('click', async (e) => {
  const button = e.target.closest('button');
  if (button?.id === 'again') {
    await draw();
    start.querySelector('#again').focus();
  } else if (button?.id === 'return') showList(false);
  else if (button) {
    const { vault } = button.dataset;
    // Without its own value, the session follows the project.
    const { error, same } = await setVault(vaultId(vault) === vaultId(sharedVault()) ? '' : vault);
    if (same) showList(false);
    else start.querySelector('#result').textContent = error ?? '';
  }
});

onSharedVault(() => last && render(...last));
draw();
