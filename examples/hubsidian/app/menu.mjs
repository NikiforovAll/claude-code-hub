import { copyText } from './copy.mjs';

const DONE_MS = 700;

// The menu of a row in the list. `rowAt` gives the row of an event, or null for a place with the menu of the browser.
// `onClose` puts the focus back.
export function setUpMenu({ menu, list, rowAt, pathOf, onClose }) {
  const button = menu.querySelector('button');
  const label = button.textContent;
  let row = null;
  let byKey = false;
  let timer = 0;

  function close(back = true) {
    if (!row) return;
    const was = row;
    row = null;
    clearTimeout(timer);
    was.classList.remove('picked');
    menu.hidePopover();
    if (back) onClose(was, byKey);
  }

  list.addEventListener('contextmenu', (e) => {
    const next = rowAt(e);
    if (!next) return;
    e.preventDefault();
    close(false);
    row = next;
    byKey = e.button !== 2;
    row.classList.add('picked');
    button.textContent = label;
    menu.showPopover();
    const at = row.getBoundingClientRect();
    const [x, y] = byKey ? [at.left + 12, at.bottom] : [e.clientX, e.clientY];
    menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
    button.focus({ preventScroll: true });
  });
  button.addEventListener('click', async (e) => {
    e.stopPropagation();
    const from = row;
    const done = await copyText(pathOf(from));
    if (row !== from) return;
    button.textContent = done ? 'Copied' : 'Not copied';
    clearTimeout(timer);
    timer = setTimeout(close, DONE_MS);
  });
  menu.addEventListener('contextmenu', (e) => e.preventDefault());
  menu.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    e.stopPropagation();
    if (e.key !== 'Escape' && e.key !== 'Tab') return;
    e.preventDefault();
    close();
  });
  menu.addEventListener('focusout', () => close(false));
  addEventListener('pointerdown', (e) => !menu.contains(e.target) && close(false), true);
  addEventListener('scroll', () => close(), true);
}
