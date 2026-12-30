const isWindows = (path) => /^(?:[a-z]:[\\/]|\\\\)/i.test(path);

// One spelling for each vault. The user, the agent and the search can write the same folder in different ways.
export function tidyPath(path) {
  const slashed = isWindows(path) ? path.replaceAll('/', '\\') : path;
  const short = slashed.replace(/[\\/]+$/, '');
  return /^(?:[a-z]:)?$/i.test(short) ? slashed : short;
}

export const vaultId = (path) => (isWindows(path) ? tidyPath(path).toLowerCase() : tidyPath(path));
export const vaultName = (path) => tidyPath(path).split(isWindows(path) ? '\\' : '/').at(-1) || path;

// The rows of the list of vaults. The one of the project has its own place, so it is in no other group.
export function groupVaults({ found, opened, shared, max }) {
  const listed = new Set([shared, ...found.map(({ path }) => path)].map(vaultId));
  return {
    found: found.filter(({ path }) => vaultId(path) !== vaultId(shared)),
    opened: opened.filter((path) => !listed.has(vaultId(path))).slice(0, max),
  };
}

// `root` is tidy already.
export const pathIn = (root, name) => (isWindows(root) ? `${root}\\${name.replaceAll('/', '\\')}` : `${root}/${name}`);
// The other way round, with `/`. Null for a path that is not below the folder.
export function nameIn(folder, path) {
  const top = pathIn(vaultId(folder), '');
  return vaultId(path).startsWith(top) ? tidyPath(path).slice(top.length).replaceAll('\\', '/') : null;
}
