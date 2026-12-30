import { bodyOf, escapeRegExp } from './text.mjs';

const MAX_RESULTS = 200;
const MAX_LINE = 240;

const { compare } = new Intl.Collator(undefined, { numeric: true });

// Every word must be in the name, an alias, the description, a tag or the text. A note with all of them in its name or an alias is first.
export function search(notes, query) {
  const words = query.normalize('NFC').split(/\s+/).filter(Boolean);
  if (!words.length) return { total: 0, results: [] };
  const tests = words.map((w) => new RegExp(escapeRegExp(w), 'iu'));
  const found = [];
  for (const note of notes.values()) {
    const about = [note.name, note.description, ...note.aliases, ...note.tags].join('\n');
    if (tests.every((t) => t.test(about) || t.test(note.text))) found.push({ note, named: [note.name, ...note.aliases].some((name) => tests.every((t) => t.test(name))) });
  }
  found.sort((a, b) => b.named - a.named || compare(a.note.name, b.note.name));
  return {
    total: found.length,
    results: found.slice(0, MAX_RESULTS).map(({ note }) => ({ path: note.path, name: note.name, ...lineWith(note, tests) })),
  };
}

function lineWith(note, tests) {
  const body = bodyOf(note);
  const at = tests.map((t) => body.search(t)).filter((i) => i >= 0);
  if (!at.length) return { line: 0, text: note.aliases.find((name) => tests.some((t) => t.test(name))) ?? '' };
  const hit = Math.min(...at);
  const from = Math.max(body.lastIndexOf('\n', hit - 1) + 1, hit - MAX_LINE / 2);
  const end = body.indexOf('\n', hit);
  return { line: note.bodyLine + body.slice(0, hit).split('\n').length - 1, text: body.slice(from, Math.min(end < 0 ? body.length : end, from + MAX_LINE)) };
}
