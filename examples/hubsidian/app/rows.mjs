import { esc, plainLine, plural } from '../plugin/plugins/hubsidian/lib/text.mjs';

// `words` is an expression with one group, or null.
export const mark = (text, words) => (words ? text.split(words).map((part, i) => (i % 2 ? `<b>${esc(part)}</b>` : esc(part))).join('') : esc(text));

// A row of the list shows about 30 characters, so the text starts a little before the first match.
export function snippet(line, words, room = 18) {
  const text = plainLine(line);
  const first = words ? text.search(words) : -1;
  let start = 0;
  if (first > room) {
    const word = text.indexOf(' ', first - 14) + 1;
    start = word > 0 && word <= first ? word : first;
  }
  return (start ? '…' : '') + mark(text.slice(start), words);
}

// A row that opens a note. `name` and `small` are HTML. In a list with its own keys, Tab skips the rows.
export const rowHtml = ({ path, line, title, skip }, name, small) =>
  `<li><a href="#" class="row" data-path="${esc(path)}"${line ? ` data-line="${line}"` : ''}${title ? ` title="${esc(title)}"` : ''}${skip ? ' tabindex="-1"' : ''}><span>${name}</span>${small && `<small>${small}</small>`}</a></li>`;

// Rows for notes, each {path, line, name, text}, with the words marked.
export const hitsHtml = (hits, words = null) => hits.map((hit) => rowHtml(hit, mark(hit.name, words), hit.text && snippet(hit.text, words, 40))).join('');

export const moreText = (shown, total) => (total > shown ? `The first ${shown} of ${total}` : '');
export function countText(shown, total = shown, one = 'note') {
  if (total > shown) return `The first ${shown} of ${plural(total, one)}`;
  return total ? plural(total, one) : `No ${one} matches`;
}
