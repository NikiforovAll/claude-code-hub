import { isWord, lettersOf, looseMatch, marksOf, parseQuery, propertyHits, testOf } from './query.mjs';
import { bodyOf } from './text.mjs';

const MAX_RESULTS = 200;
const MAX_LINE = 240;
const [SAME, STARTS, NAMED, LOOSE, TEXT] = [0, 1, 2, 3, 4];

const { compare } = new Intl.Collator(undefined, { numeric: true });

// Every term must fit the note. The notes that fit by their name or an alias are first, then those that fit by their text.
// A `query` block has the order of the names, and no loose match.
export function search(notes, query, { isBlock = false } = {}) {
  const terms = parseQuery(query);
  if (!terms.length) return { total: 0, results: [] };
  const words = terms.filter(isWord).map((t) => ({ value: t.value, test: testOf(t), inName: marksOf([t]) }));
  const others = terms.filter((t) => !isWord(t)).map(testOf);
  const typed = words.map((w) => w.value).join(' ').toLowerCase();
  const letters = lettersOf(terms);

  function rankOf(name) {
    if (words.every((w) => w.inName.test(name))) return name.toLowerCase() === typed ? SAME : name.toLowerCase().startsWith(typed) ? STARTS : NAMED;
    return !isBlock && looseMatch(name, letters) ? LOOSE : TEXT;
  }
  const found = [];
  for (const note of notes) {
    if (!others.every((test) => test(note))) continue;
    let best = { rank: TEXT, name: '' };
    if (words.length) for (const name of [note.name, ...note.aliases]) {
      const rank = rankOf(name);
      if (rank < best.rank) best = { rank, name };
    }
    if (best.rank < TEXT || words.every((w) => w.test(note))) found.push({ note, ...best });
  }
  found.sort((a, b) => (!isBlock && a.rank - b.rank) || (a.rank === LOOSE && a.name.length - b.name.length) || compare(a.note.name, b.note.name));

  const marks = marksOf(terms);
  const properties = terms.filter((t) => t.kind === 'property' && !t.not);
  // The line to show: the first one with a match in the text, else the alias or the property that fits.
  const contextOf = ({ note, rank, name }) => {
    const alias = rank < TEXT && name !== note.name ? name : '';
    return (rank !== LOOSE && marks && lineWith(note, marks)) || { line: 0, text: alias || (properties[0] ? propertyHits(note.props, properties[0])[0] : '') };
  };
  return {
    total: found.length,
    results: found.slice(0, MAX_RESULTS).map((hit) => ({ path: hit.note.path, name: hit.note.name, byName: hit.rank < TEXT, loose: hit.rank === LOOSE, ...contextOf(hit) })),
  };
}

function lineWith(note, marks) {
  const body = bodyOf(note);
  const hit = body.search(marks);
  return hit < 0 ? null : lineAt(note, body, hit);
}

// The line of the file that has the place `hit` of the body, and its text around it. `before` is the number of lines above it in the body.
export function lineAt(note, body, hit, before = body.slice(0, hit).split('\n').length - 1) {
  const from = Math.max(body.lastIndexOf('\n', hit - 1) + 1, hit - MAX_LINE / 2);
  const end = body.indexOf('\n', hit);
  return { line: note.bodyLine + before, text: body.slice(from, Math.min(end < 0 ? body.length : end, from + MAX_LINE)) };
}
