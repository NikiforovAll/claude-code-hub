import { baseName, dirName } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { byName } from '../plugin/plugins/hubsidian/lib/vault.mjs';

const MAX_DEPTH = 20;

// The tags of the notes as [{name, path, count, inner}], nested at `/`. A note counts once for a tag and for each tag around it.
export function tagsOf(notes) {
  const top = new Map();
  for (const { tags } of notes) {
    const counted = new Set();
    for (const tag of tags) {
      let level = top;
      let outer = '';
      for (const name of tag.split('/').filter(Boolean).slice(0, MAX_DEPTH)) {
        const key = name.toLowerCase();
        if (!level.has(key)) level.set(key, { name, path: outer + name, count: 0, inner: new Map() });
        const node = level.get(key);
        if (!counted.has(node)) node.count++;
        counted.add(node);
        level = node.inner;
        outer = `${node.path}/`;
      }
    }
  }
  const sorted = (level) => [...level.values()].sort((a, b) => byName(a.name, b.name)).map((node) => ({ ...node, inner: sorted(node.inner) }));
  return sorted(top);
}

// The notes of a group and of those inside it, in the order of the list.
export const notesIn = ({ notes, groups }) => [...notes, ...groups.flatMap(notesIn)];
export const groupsIn = (group) => [group, ...group.groups.flatMap(groupsIn)];

// Turns the groups of the vault, [{name, notes}] in their order, into nested ones. Only a folder is nested: a group
// that a property names, such as `CI/CD`, is one group. Gives the outer node, the nodes by path, and for each note
// the paths of the groups around it, from the outside.
export function treeOf(groups) {
  const top = { name: '', path: '', depth: 0, notes: [], groups: [] };
  const nodes = new Map([['', top]]);
  const around = new Map();
  for (const { name, notes } of groups) {
    const parts = name.split('/');
    const nested = parts.length <= MAX_DEPTH && notes.some((n) => dirName(n.path) === name);
    const paths = !name ? [] : nested ? parts.map((_, i) => parts.slice(0, i + 1).join('/')) : [name];
    let node = top;
    for (const path of paths) {
      if (!nodes.has(path)) {
        const inner = { name: nested ? baseName(path) : path, path, depth: node.depth + 1, notes: [], groups: [] };
        nodes.set(path, inner);
        node.groups.push(inner);
      }
      node = nodes.get(path);
    }
    node.notes.push(...notes);
    for (const { path } of notes) around.set(path, paths);
  }
  return { top, nodes, around };
}
