// Every button with `data-obsidian`, the path of a file in the vault, opens that file in Obsidian.
import { get, root } from './api.mjs';
import { pathIn } from './vault-path.mjs';

const box = document.getElementById('unknown');
const status = box.querySelector('[role=status]');
const folder = box.querySelector('code');
let from = null;

function launch(url) {
  Object.assign(document.createElement('a'), { href: url, target: '_blank', rel: 'noopener' }).click();
}

function explain(button) {
  from = button.isConnected ? button : document.getElementById('obsidian');
  folder.textContent = root;
  status.textContent = '';
  box.showPopover();
  const at = from.getBoundingClientRect();
  const below = at.bottom + 6;
  const top = below + box.offsetHeight < innerHeight - 8 ? below : at.top - box.offsetHeight - 6;
  box.style.top = `${Math.max(8, top)}px`;
  box.style.left = `${Math.max(8, Math.min(at.left, innerWidth - box.offsetWidth - 8))}px`;
  box.querySelector('button').focus();
}

async function openInObsidian(button) {
  const { obsidian: path } = button.dataset;
  if (button.ariaBusy) return;
  button.ariaBusy = 'true';
  const { known } = await get('obsidian').catch(() => ({}));
  button.ariaBusy = null;
  if (known === false) return explain(button);
  box.hidePopover();
  launch(`obsidian://open?path=${encodeURIComponent(pathIn(root, path))}`);
}

// The board's frame may refuse the Clipboard API. The text is then copied the old way.
async function copyPath() {
  let done = await navigator.clipboard?.writeText(root).then(() => true, () => false);
  if (!done) {
    getSelection().selectAllChildren(folder);
    done = document.execCommand('copy');
    if (done) getSelection().removeAllRanges();
  }
  status.textContent = done ? 'Copied' : 'Select the path and copy it.';
}

document.addEventListener('click', (e) => {
  const button = e.target.closest('button[data-obsidian]');
  if (button) openInObsidian(button);
});
box.addEventListener('click', (e) => {
  // The page takes the focus back after a click with the mouse. Here it stays in the message.
  e.stopPropagation();
  const { act } = e.target.dataset;
  if (act === 'copy') copyPath();
  else if (act === 'vaults') launch('obsidian://choose-vault');
});
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !box.matches(':popover-open')) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  box.hidePopover();
  from.focus();
}, true);
