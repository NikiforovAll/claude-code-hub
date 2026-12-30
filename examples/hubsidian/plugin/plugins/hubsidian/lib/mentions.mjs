import { withoutLinks } from './note.mjs';
import { marksOfNames } from './query.mjs';
import { lineAt } from './search.mjs';
import { bodyOf } from './text.mjs';
import { byName } from './vault.mjs';

const MAX_RESULTS = 200;
const WEB_LINK = String.raw`\[[^[\]\n]{0,500}\]\([^()\n]{0,1000}\)|https?:\/\/\S+`;

// The lines of other notes that have the name or an alias of the note in their text, outside links and code.
export function mentionsOf(notes, path) {
  const note = notes.get(path);
  const names = note && marksOfNames(note);
  if (!names) return { total: 0, results: [] };
  const pattern = new RegExp(`${WEB_LINK}|${names.source}`, 'giu');
  const results = [];
  let total = 0;
  const others = [...notes.values()].filter((other) => other !== note && names.test(other.text)).sort((a, b) => byName(a.name, b.name));
  for (const other of others) {
    const body = bodyOf(other);
    let lineEnd = -1;
    let before = 0;
    let at = 0;
    for (const { 1: name, index } of withoutLinks(body).matchAll(pattern)) {
      if (!name || index < lineEnd) continue;
      lineEnd = body.indexOf('\n', index);
      if (lineEnd < 0) lineEnd = body.length;
      if (++total > MAX_RESULTS) continue;
      before += body.slice(at, index).split('\n').length - 1;
      at = index;
      results.push({ path: other.path, name: other.name, ...lineAt(other, body, index, before) });
    }
  }
  return { total, results };
}
