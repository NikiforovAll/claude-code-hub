import { vaultId } from './vault-path.mjs';

// Browser storage can be full or off. Then a read gives null, a write gives false, and the page goes on.
export function read(area, key) {
  try {
    return JSON.parse(globalThis[area].getItem(key));
  } catch {
    return null;
  }
}

export function write(area, key, value) {
  try {
    if (value === null) globalThis[area].removeItem(key);
    else globalThis[area].setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function keys(area, prefix) {
  try {
    return Object.keys(globalThis[area]).filter((key) => key.startsWith(prefix));
  } catch {
    return [];
  }
}

const MAX_ENTRIES = 50;

// One entry for each folder, with the time of its last change. The oldest go first.
export function entryOf(prefix, folder) {
  const key = prefix + vaultId(folder);
  return {
    key,
    read: () => read('localStorage', key) ?? {},
    change(values) {
      const old = read('localStorage', key);
      const saved = write('localStorage', key, { ...old, ...values, at: Date.now() });
      if (old || !saved) return;
      const others = keys('localStorage', prefix).filter((k) => k !== key).map((k) => [k, read('localStorage', k)?.at ?? 0]);
      for (const [k] of others.sort((a, b) => b[1] - a[1]).slice(MAX_ENTRIES - 1)) write('localStorage', k, null);
    },
  };
}

// What the page remembers about a vault between visits: {at, note, recent, list, outline, folded}.
export const memoryOf = (root) => entryOf('hubsidian-vault:', root);

// The vaults that were open in a project, newest first.
const MAX_OPENED = 10;
const projectOf = (project) => entryOf('hubsidian-project:', project);
export const openedIn = (project) => (project && projectOf(project).read().vaults) || [];
export function rememberOpened(project, root) {
  if (project) projectOf(project).change({ vaults: [root, ...openedIn(project).filter((path) => vaultId(path) !== vaultId(root))].slice(0, MAX_OPENED) });
}
