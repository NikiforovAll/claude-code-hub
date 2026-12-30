import { esc } from '../plugin/plugins/hubsidian/lib/text.mjs';
import { setUpRows } from './panel.mjs';

// The headings of the note. `elementsOf()` gives the elements of the note by line, and `go(line)` shows a line.
export function setUpOutline({ panel, main, isOpen, elementsOf, go }) {
  const list = panel.querySelector('ul');
  const rows = setUpRows(list, '.row', 'Outline, use the arrow keys');
  let headings = [];
  let targets = null;
  let current = -1;
  let jumpedTo = null;
  let waiting = 0;

  function mark(i) {
    if (i === current) return;
    list.children[current]?.firstElementChild.removeAttribute('aria-current');
    current = i;
    const row = list.children[i]?.firstElementChild;
    if (!rows.hasFocus()) rows.setStop(row);
    row?.setAttribute('aria-current', 'location');
    row?.scrollIntoView({ block: 'nearest' });
  }

  // A heading in a closed callout has no place of its own.
  const topOf = (el) => (el.closest('details:not([open])') ?? el).getBoundingClientRect().top;

  function follow() {
    waiting = 0;
    if (!isOpen() || !headings.length || main.scrollTop === jumpedTo) return;
    jumpedTo = null;
    if (!targets) {
      const elements = elementsOf();
      targets = headings.map((h, i) => ({ i, el: elements.get(h.line) })).filter((t) => t.el);
    }
    const edge = main.getBoundingClientRect().top + 24 + (parseFloat(getComputedStyle(main).scrollPaddingTop) || 0);
    let from = 0;
    let to = targets.length;
    while (from < to) {
      const mid = (from + to) >> 1;
      if (topOf(targets[mid].el) <= edge) from = mid + 1;
      else to = mid;
    }
    mark(from ? targets[from - 1].i : -1);
  }
  const later = () => {
    if (!waiting && isOpen()) waiting = requestAnimationFrame(follow);
  };
  main.addEventListener('scroll', later, { passive: true });

  list.addEventListener('click', async (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    e.preventDefault();
    const i = [...list.children].indexOf(row.parentElement);
    await go(headings[i].line);
    mark(i);
    jumpedTo = main.scrollTop;
  });

  let drawn = null;
  // Without `next` it draws the same headings, for when the panel opens.
  function draw(next = headings) {
    if (next !== headings) targets = null;
    headings = next;
    if (!isOpen()) return;
    const top = Math.min(...headings.map((h) => h.level));
    const html = headings.map((h) => `<li><a href="#" class="row" tabindex="-1" style="--in: ${h.level - top}"><span>${esc(h.text || '(no text)')}</span></a></li>`).join('');
    if (html !== drawn) {
      list.innerHTML = drawn = html;
      current = -1;
      rows.setStop();
    }
    panel.querySelector('p').hidden = headings.length > 0;
    later();
  }
  function focus() {
    follow();
    rows.focusStop();
  }
  return { draw, focus, hasFocus: rows.hasFocus };
}
