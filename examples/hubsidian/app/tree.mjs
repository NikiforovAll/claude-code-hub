import { baseName, dirName } from '../plugin/plugins/hubsidian/lib/links.mjs';

const MAX_DEPTH = 20;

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
