// The notes in the order the user opened them, as in a browser: {path, place, walk}.
const MAX = 100;

export function createTrail(saved) {
  let list = saved?.list ?? [];
  let at = saved?.at ?? -1;
  return {
    get current() {
      return list[at];
    },
    push(path) {
      list = [...list.slice(0, at + 1), { path }].slice(-MAX);
      at = list.length - 1;
    },
    // All notes of a walk are one step: each takes the place of the one before, and the note where it started ends it.
    walk(path) {
      if (list[at]?.walk) at--;
      if (list[at]?.path === path) list = list.slice(0, at + 1);
      else {
        this.push(path);
        list[at].walk = true;
      }
    },
    // The next entry in a direction (-1 or 1) whose file is still there, or null. It counts from the current entry, or from `from`.
    next(step, has, from = list[at]) {
      for (let i = list.indexOf(from) + step; list[i]; i += step) if (has(list[i].path)) return list[i];
      return null;
    },
    go(entry) {
      delete entry.walk;
      at = list.indexOf(entry);
    },
    toJSON: () => ({ list, at }),
  };
}
