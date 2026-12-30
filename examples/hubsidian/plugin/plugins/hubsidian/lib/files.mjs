// Finds and reads the files of a vault. Nothing here writes.
import fs from 'node:fs';
import path from 'node:path';
import { isNote } from './links.mjs';
import { decode, parseNote } from './note.mjs';
import { createIndex } from './vault.mjs';

const MB = 1024 * 1024;
const MAX_NOTE = 20 * MB;
const READS = 48;
const WHY = { EACCES: 'no permission', EPERM: 'no permission or in use', EBUSY: 'in use by another program', ENOENT: 'gone', EISDIR: 'a folder' };
export const isHidden = (name) => name.split(/[\\/]/).some((part) => part.startsWith('.'));

export const isInside = (base, file, lib = path) => {
  const relative = lib.relative(base, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${lib.sep}`) && !lib.isAbsolute(relative);
};

// Windows signs in to a server when it follows a link to it, so a vault must not send us there. A WSL folder is on this computer.
export const isNetwork = (file) => /^\\\\(?!wsl(\$|\.localhost)\\)/i.test(file);

// Follows the links in `name` below `base` one by one. Null for one that leads to the network.
export async function follow(base, name) {
  let at = base;
  const rest = path.normalize(name).split(path.sep).filter(Boolean);
  for (let links = 0; rest.length; ) {
    const next = path.join(at, rest.shift());
    const target = await fs.promises.readlink(next).catch(() => null);
    if (target === null) {
      at = next;
      continue;
    }
    const to = path.resolve(at, target);
    if (++links > 40 || isNetwork(to)) return null;
    at = path.parse(to).root;
    rest.unshift(...to.slice(at.length).split(path.sep).filter(Boolean));
  }
  return at;
}

// The real path of a file in the vault, or null when it is hidden, gone or outside.
export async function fileIn(root, name) {
  // On Windows a colon in a name opens another stream of the file.
  if (!name || name.includes('\0') || isHidden(name) || (path.sep === '\\' && name.includes(':'))) return null;
  const base = await fs.promises.realpath(root);
  const found = await follow(base, name);
  const file = found && (await fs.promises.realpath(found).catch(() => null));
  return file && isInside(base, file) && !isHidden(path.relative(base, file)) ? file : null;
}

// Every file of the vault as a path with `/`. A link to a file counts when the file is in the vault, a link to a folder never does.
export async function walk(root, below = '') {
  const found = [];
  const visit = async (dir) => {
    let entries;
    try {
      entries = await fs.promises.readdir(path.join(root, dir), { withFileTypes: true });
    } catch (e) {
      if (dir === below) throw e;
      return;
    }
    const folders = [];
    for (const entry of entries) {
      if (isHidden(entry.name)) continue;
      const name = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) folders.push(name);
      else if (entry.isFile()) found.push(name);
      else if (entry.isSymbolicLink()) {
        const target = await fileIn(root, name);
        if (target && (await fs.promises.stat(target)).isFile()) found.push(name);
      }
    }
    await Promise.all(folders.map(visit));
  };
  await visit(below);
  return found;
}

const timesOf = (stat) => ({ size: stat?.size ?? 0, ctime: stat?.birthtimeMs || (stat?.ctimeMs ?? 0), mtime: stat?.mtimeMs ?? 0 });

// `name` must come from `walk` or have passed `fileIn`. Gives {text, error, code, stat}.
export async function readText(root, name, max = MAX_NOTE) {
  const file = path.join(root, name);
  let stat;
  try {
    stat = await fs.promises.stat(file);
    if (stat.size > max) return { text: '', error: `The file is larger than ${max / MB} MB`, stat };
    const text = decode(await fs.promises.readFile(file));
    return { text: text ?? '', error: text === null ? 'The file is not text' : null, stat };
  } catch (e) {
    return { text: '', error: `The file cannot be read: ${WHY[e.code] ?? e.code ?? e.message}`, stat, code: e.code };
  }
}

export async function readNote(root, name) {
  const { text, error, code, stat } = await readText(root, name);
  const more = { error, text, ...timesOf(stat), ...(code && { code }) };
  try {
    return { ...parseNote(name, text), ...more };
  } catch {
    return { ...parseNote(name, ''), ...more, error: 'The note cannot be read' };
  }
}

export async function forEach(list, run) {
  const queue = [...list];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(READS, queue.length) }, async () => {
      while (next < queue.length) await run(queue[next++]);
    }),
  );
}

export const readInto = (index, root, names) => forEach(names.filter(isNote), async (name) => index.set(name, await readNote(root, name)));

// The size and the times of the files that are not notes, for those not read yet.
export const readStats = (index, root) => forEach([...index.files].filter((name) => !isNote(name) && !index.stats.has(name)), async (name) => {
  const file = await fileIn(root, name);
  const stat = file && (await fs.promises.stat(file).catch(() => null));
  index.stats.set(name, stat ? timesOf(stat) : {});
});

export async function readVault(root) {
  const index = createIndex();
  const names = await walk(root);
  index.setFiles(names);
  await readInto(index, root, names);
  return index;
}
