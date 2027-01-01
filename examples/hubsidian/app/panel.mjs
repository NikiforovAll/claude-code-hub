// A side panel. `rest` gets the focus when it closes. On a wide page it has its own column and `remember` keeps the choice; on a narrow one it lies over the note.
export function setUpPanel({ name, panel, rest, button, wide, open = true, remember, onChange = () => {} }) {
  const query = matchMedia(wide);
  let docked = open;
  let over = false;
  const isOpen = () => (query.matches ? docked : over);
  function draw() {
    const had = panel.contains(document.activeElement);
    document.body.classList.toggle(`no-${name}`, !isOpen());
    button.setAttribute('aria-expanded', isOpen());
    if (had && !isOpen()) rest.focus({ preventScroll: true });
    onChange();
  }
  function set(yes) {
    if (yes === isOpen()) return;
    if (query.matches) remember((docked = yes));
    else over = yes;
    draw();
  }
  const leave = () => !query.matches && set(false);
  query.addEventListener('change', () => {
    over = false;
    draw();
  });
  panel.addEventListener('focusout', (e) => {
    if (e.relatedTarget && !panel.contains(e.relatedTarget) && e.relatedTarget !== button && e.relatedTarget !== rest) leave();
  });
  draw();
  return { isOpen, set, leave, isOver: () => !query.matches && over };
}

// The keys of a list: the arrows, Home, End and Enter. A read-only field before the list holds the focus and points to
// the row, because Vimium takes plain keys unless a text field has the focus.
// `next(key, all, at)` gives the index of the row that a key goes to, or undefined when the key is not for the list.
const nextRow = (key, all, at) => at + { ArrowDown: 1, ArrowUp: -1, Home: -1e9, End: 1e9 }[key];
let ids = 0;
export function setUpRows(list, selector, label, next = nextRow) {
  const field = Object.assign(document.createElement('input'), { className: 'keys', readOnly: true, ariaLabel: label });
  field.setAttribute('aria-controls', (list.id ||= `rows-${++ids}`));
  list.before(field);
  let stop = null;
  const at = () => (stop && list.contains(stop) ? stop : null);
  // Without a row it is the first one.
  function setStop(row = null) {
    row ??= list.querySelector(selector);
    stop?.classList.remove('stop');
    stop = row;
    field.tabIndex = row ? 0 : -1;
    if (!row) return field.removeAttribute('aria-activedescendant');
    row.classList.add('stop');
    field.setAttribute('aria-activedescendant', (row.id ||= `row-${++ids}`));
  }
  function focus(row, { scroll = true } = {}) {
    if (!row) return;
    setStop(row);
    if (scroll) row.scrollIntoView({ block: 'nearest' });
    field.focus({ preventScroll: true });
  }
  field.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'Enter' || e.key === ' ') at()?.click();
    else {
      const all = [...list.querySelectorAll(selector)];
      const to = next(e.key, all, all.indexOf(at()));
      if (!Number.isInteger(to)) return;
      focus(all[Math.max(0, Math.min(all.length - 1, to))]);
    }
    e.preventDefault();
  });
  // The row of an event. With the keyboard, its target is the field.
  const rowOf = ({ target }) => (target === field ? at() : target.closest(selector));
  return { at, rowOf, setStop, focus, hasFocus: () => document.activeElement === field, focusStop: () => focus(at()), focusFirst: () => focus(list.querySelector(selector)) };
}
