// Tells if Obsidian can open a vault. It only opens the vaults in its `obsidian.json`, and has no link that adds one.
// The format of that file is not documented, so it is only read, and any doubt counts as "cannot tell".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInside } from './plugin/plugins/hubsidian/lib/files.mjs';

function foldersOf(platform, env, home) {
  if (platform === 'win32') return [env.APPDATA || path.join(home, 'AppData', 'Roaming')];
  if (platform === 'darwin') return [path.join(home, 'Library', 'Application Support')];
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const flatpak = path.join(home, '.var', 'app', 'md.obsidian.Obsidian', 'config');
  const snap = path.join(home, 'snap', 'obsidian', 'current', '.config');
  return [config, flatpak, snap];
}

export const configFiles = ({ platform = process.platform, env = process.env, home = os.homedir() } = {}) =>
  foldersOf(platform, env, home).map((folder) => path.join(folder, 'obsidian', 'obsidian.json'));

// The folders in one file, null when they cannot be read, undefined when there is no file.
async function vaultsIn(file) {
  try {
    const { vaults } = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    const paths = Object.values(vaults).map((vault) => vault.path);
    return paths.every((at) => typeof at === 'string') ? paths : null;
  } catch (e) {
    return e.code === 'ENOENT' ? undefined : null;
  }
}

// True when the vault or a folder above it is in the list, false when it is not, null when that is not clear.
export async function isKnown(root, { platform = process.platform, ...from } = {}) {
  const lists = (await Promise.all(configFiles({ platform, ...from }).map(vaultsIn))).filter((list) => list !== undefined);
  const lib = platform === 'win32' ? path.win32 : path.posix;
  const same = (at) => lib.resolve(platform === 'darwin' ? at.normalize('NFC').toLowerCase() : at);
  const here = same(root);
  const covers = (at) => lib.relative(at, here) === '' || isInside(at, here, lib);
  if (lists.some((list) => list?.some((at) => lib.isAbsolute(at) && covers(same(at))))) return true;
  return !lists.length || lists.includes(null) ? null : false;
}
