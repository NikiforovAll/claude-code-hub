// Vimium takes plain letters unless a text field has the focus, and Excalidraw ignores keys from one. The add-on helper
// has a hidden field against Vimium. As type `search` it still is a text field for Vimium, but not for Excalidraw.
const COPIED = ['key', 'code', 'location', 'ctrlKey', 'shiftKey', 'altKey', 'metaKey', 'repeat'];
// The zoom keys as the board claims them, with the code that Excalidraw knows them by. A layout can have + on another key.
const ZOOM = { '+': 'Equal', '=': 'Equal', '-': 'Minus', _: 'Minus', 0: 'Digit0', NumpadAdd: 'NumpadAdd', NumpadSubtract: 'NumpadSubtract', Numpad0: 'Numpad0' };
let field = null;

const editor = () => document.querySelector('#editor .excalidraw');

const copyOf = (e, changes) => new KeyboardEvent(e.type, { ...Object.fromEntries(COPIED.map((k) => [k, e[k]])), bubbles: true, cancelable: true, ...changes });
const zoomCode = (e) => (e.ctrlKey || e.metaKey) && !e.altKey && (ZOOM[e.key] ?? ZOOM[e.code]);

// The board claims the zoom keys for the page as a whole, and the helper hands a claimed key over but does not keep it
// from Excalidraw: both would zoom. The helper reads the same list after this.
function keepZoomKeys(e) {
  if (e.source === parent && e.data?.type === 'hub:hostKeys') e.data.keys = e.data.keys.filter((k) => !zoomCode(k));
}

function zoomCanvas(e) {
  const code = e.isTrusted && zoomCode(e);
  if (!code) return;
  // Also with no drawing open: the browser would zoom the whole hub.
  e.preventDefault();
  e.stopImmediatePropagation();
  const to = e.target.matches('.excalidraw-wysiwyg') ? e.target : editor();
  to?.dispatchEvent(copyOf(e, { code }));
}

function sendOn(e) {
  const to = editor();
  // Ctrl+Alt belongs to the hub. The helper has already stopped the keys of the board.
  if (!to || e.defaultPrevented || (e.ctrlKey && e.altKey && !e.getModifierState('AltGraph'))) return;
  e.stopPropagation();
  if (!to.dispatchEvent(copyOf(e))) e.preventDefault();
}

export function startKeys() {
  addEventListener('message', keepZoomKeys);
  addEventListener('keydown', zoomCanvas, true);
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
