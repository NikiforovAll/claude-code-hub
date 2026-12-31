// Vimium takes plain letters unless a text field has the focus, and Excalidraw ignores keys from one. The add-on helper
// has a hidden field against Vimium. As type `search` it still is a text field for Vimium, but not for Excalidraw.
const COPIED = ['key', 'code', 'location', 'ctrlKey', 'shiftKey', 'altKey', 'metaKey', 'repeat'];
let field = null;

const editor = () => document.querySelector('#editor .excalidraw');

function sendOn(e) {
  const to = editor();
  // Ctrl+Alt belongs to the hub. The helper has already stopped the keys of the board.
  if (!to || e.defaultPrevented || (e.ctrlKey && e.altKey && !e.getModifierState('AltGraph'))) return;
  const copy = new KeyboardEvent(e.type, { ...Object.fromEntries(COPIED.map((k) => [k, e[k]])), bubbles: true, cancelable: true });
  e.stopPropagation();
  if (!to.dispatchEvent(copy)) e.preventDefault();
}

export function startKeys() {
  globalThis.CckAddon.keys({ own: 'the tools and the shortcuts of Excalidraw' });
  field = document.querySelector('input[aria-label^="Keys:"]');
  field.type = 'search';
  for (const type of ['keydown', 'keyup']) field.addEventListener(type, sendOn);
  addEventListener('focusin', (e) => e.target === editor() && focusKeys());
}

export const focusKeys = () => field.focus({ preventScroll: true });

// Excalidraw takes copy and paste only when the focus is inside its container.
export function moveKeysIntoEditor() {
  const hadFocus = document.activeElement === field || document.activeElement === document.body;
  document.querySelector('#editor .excalidraw-container')?.append(field);
  if (hadFocus && document.hasFocus()) focusKeys();
}

export function moveKeysOut() {
  document.body.append(field);
}
