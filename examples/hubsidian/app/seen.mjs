// What the user has seen of a vault, as {since, seen}: all changes up to `since`, and those up to seen[path] for one note.
import { entryOf } from './storage.mjs';

// A copied file keeps its old change time, and only its creation is new.
export const timeOf = ({ mtime, ctime }) => Math.max(mtime, ctime);

const seenUntil = ({ since, seen }, path) => Math.max(since, seen[path] ?? 0);
export const isChanged = (state, { path, time }) => time > seenUntil(state, path);
export const changedIn = (state, notes) => notes.filter((note) => isChanged(state, note)).sort((a, b) => b.time - a.time);

export const withNote = (state, { path, time }) => ({ ...state, seen: { ...state.seen, [path]: time } });
// A time in the future stays with its note, or it would hide the next changes of the others.
export function withAll({ since }, notes, now) {
  const late = notes.filter(({ time }) => time > now);
  return { since: notes.reduce((last, { time }) => (time > now ? last : Math.max(last, time)), since), seen: Object.fromEntries(late.map(({ path, time }) => [path, time])) };
}

// Keeps the state in the page too, for a browser that saves nothing.
export function createSeen(root) {
  const store = entryOf('hubsidian-seen:', root);
  let state = { since: Date.now(), seen: {} };
  const load = () => {
    const { since, seen } = store.read();
    if (since) state = { since, seen: seen ?? {} };
    return !!since;
  };
  const save = (next) => {
    state = next;
    store.change(state);
  };
  if (!load()) save(state);
  return {
    key: store.key,
    load,
    changed: (notes) => changedIn(state, notes),
    see: (note) => isChanged(state, note) && save(withNote(state, note)),
    seeAll: (notes) => save(withAll(state, notes, Date.now())),
    keepOnly(files) {
      const kept = Object.entries(state.seen).filter(([path]) => files.has(path));
      if (kept.length < Object.keys(state.seen).length) save({ ...state, seen: Object.fromEntries(kept) });
    },
  };
}

// Made at the first use, because the page and the server load this file at their start.
let formats;
const formatsOf = () => (formats ??= {
  time: new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }),
  day: new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }),
  year: new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }),
});
export function whenText(time, now = Date.now()) {
  const { time: clock, day, year } = formatsOf();
  const [at, today] = [new Date(time), new Date(now)];
  if (at.toDateString() === today.toDateString()) return clock.format(at);
  return (at.getFullYear() === today.getFullYear() ? day : year).format(at);
}
