// An index of a vault, in memory. It knows no file system: files.mjs reads the files.
import { baseName, createResolver, dirName, findTarget, indexOf, isBase, isNote } from './links.mjs';

export const { compare: byName } = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// Claude Code reads these by their name, so they need no link and no description.
const isForAgent = (path) => /(^|\/)(CLAUDE|AGENTS)\.md$/.test(path);

export function createIndex() {
  const notes = new Map();
  const stats = new Map();
  let files = new Set();
  let resolve = createResolver([]);
  let version = 0;
  let stale = false;
  let incoming = null;
  const resolved = new WeakMap();

  const fresh = () => {
    if (!stale) return;
    resolve = createResolver(files);
    version++;
    stale = false;
  };
  const find = (link, from) => {
    fresh();
    return resolve(link, from);
  };

  // Each link of a note with `to`, the path it opens or null.
  function outgoing(path) {
    const note = notes.get(path);
    if (!note) return [];
    fresh();
    const known = resolved.get(note);
    if (known?.version === version) return known.links;
    const links = note.links.map((link) => ({ ...link, to: resolve(link.path, path) }));
    resolved.set(note, { version, links });
    return links;
  }

  function allIncoming() {
    if (incoming && !stale) return incoming;
    fresh();
    incoming = new Map();
    for (const from of notes.keys()) {
      for (const link of outgoing(from)) {
        if (!link.to || link.to === from) continue;
        if (!incoming.has(link.to)) incoming.set(link.to, []);
        incoming.get(link.to).push({ ...link, from });
      }
    }
    return incoming;
  }

  // The notes, and the bases as rows next to them, for the list and the search.
  const baseRow = (path) => ({ path, name: baseName(path), description: '', group: '', aliases: [], tags: [], props: {}, bodyLine: 1, text: '' });
  const listed = () => [...notes.values(), ...[...files].filter(isBase).map(baseRow)];

  const indexPath = () => indexOf(find);

  const groupOf = (note) => note.group || dirName(note.path);

  // The index first, then what it links in its order, then the rest by name. A group is where its first note is.
  function ordered(list = notes.values()) {
    const index = indexPath();
    const rank = new Map(index ? [[index, -1]] : []);
    outgoing(index).forEach(({ to }, i) => {
      if (to && !rank.has(to)) rank.set(to, i);
    });
    const rankOf = (note) => rank.get(note.path) ?? Number.POSITIVE_INFINITY;
    const order = (a, b) => (a === b ? 0 : a - b);
    const groups = new Map();
    for (const note of list) {
      const name = groupOf(note);
      if (!groups.has(name)) groups.set(name, { name, rank: Number.POSITIVE_INFINITY, notes: [] });
      const group = groups.get(name);
      group.rank = Math.min(group.rank, rankOf(note));
      group.notes.push(note);
    }
    for (const group of groups.values()) group.notes.sort((a, b) => order(rankOf(a), rankOf(b)) || byName(a.name, b.name) || byName(a.path, b.path));
    return [...groups.values()].sort((a, b) => (a.name !== '') - (b.name !== '') || order(a.rank, b.rank) || byName(a.name, b.name));
  }

  // What is wrong with the vault, as {kind, path, line, text}.
  function check() {
    const faults = [];
    const index = indexPath();
    for (const { notes: list } of ordered()) {
      for (const note of list) {
        const { path } = note;
        if (note.error) faults.push({ kind: 'unreadable', path, line: 1, text: note.error });
        if (note.propsError) faults.push({ kind: 'properties', path, line: 1, text: note.propsError });
        for (const { to, raw, sub, line } of outgoing(path)) {
          const target = to && notes.get(to);
          if (!to) faults.push({ kind: 'broken', path, line, text: raw });
          else if (sub && target && !target.error && !findTarget(target, sub)) faults.push({ kind: 'broken', path, line, text: `${raw} (no such ${sub.startsWith('^') ? 'block' : 'heading'} in ${to})` });
        }
        if (isForAgent(path)) continue;
        if (path !== index && !allIncoming().has(path)) faults.push({ kind: 'orphan', path, line: 1, text: '' });
        if (!note.description && !note.error) faults.push({ kind: 'description', path, line: 1, text: '' });
      }
    }
    return faults;
  }

  return {
    notes,
    // {size, ctime, mtime} of files that are not notes, for those that a base asked for.
    stats,
    resolve: find,
    get files() {
      return files;
    },
    setFiles(paths) {
      files = new Set(paths);
      stale = true;
    },
    // `note` is what parseNote gives, or null for a file that is not a note.
    set(path, note) {
      if (!files.has(path)) {
        files.add(path);
        stale = true;
      }
      if (note && isNote(path)) notes.set(path, note);
      stats.delete(path);
      incoming = null;
    },
    remove(path) {
      if (files.delete(path)) stale = true;
      notes.delete(path);
      stats.delete(path);
      incoming = null;
    },
    outgoing,
    backlinks: (path) => allIncoming().get(path) ?? [],
    listed,
    indexPath,
    ordered,
    check,
  };
}
