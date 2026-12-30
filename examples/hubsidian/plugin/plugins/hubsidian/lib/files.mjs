// Finds and reads the files of a vault. Nothing here writes.
import fs from 'node:fs';
import path from 'node:path';
import { isNote } from './links.mjs';
import { decode, parseNote } from './note.mjs';
import { createIndex } from './vault.mjs';

const MAX_NOTE = 20 * 1024 * 1024;
const READS = 48;
const WHY = { EACCES: 'no permission', EPERM: 'no permission or in use', EBUSY: 'in use by another program', ENOENT: 'gone', EISDIR: 'a folder' };
export const isHidden = (name) => name.split('/').some((part) => part.startsWith('.'));

const isInside = (base, file) => {
  const relative = path.relative(base, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

// The real path of a file in the vault, or null when it is hidden, gone or outside.
export async function fileIn(root, name) {
  if (!name || name.includes('\0') || isHidden(name.replaceAll('\\', '/'))) return null;
  const [base, file] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(path.join(root, name)).catch(() => null)]);
  return file && isInside(base, file) ? file : null;
}

// Every file of the vault as a path with `/`. A link to a file counts when the file is in the vault, a link to a folder never does.
export async function walk(root, below = '') {
  const real = await fs.promises.realpath(root);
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
        const target = await fs.promises.realpath(path.join(root, name)).catch(() => null);
        if (target && isInside(real, target) && (await fs.promises.stat(target)).isFile()) found.push(name);
      }
    }
    await Promise.all(folders.map(visit));
  };
  await visit(below);
  return found;
}

const broken = (name, error, stat) => ({ ...parseNote(name, ''), error, text: '', mtime: stat?.mtimeMs ?? 0 });

// `name` must come from `walk` or have passed `fileIn`.
export async function readNote(root, name) {
  const file = path.join(root, name);
  let stat;
  try {
    stat = await fs.promises.stat(file);
    if (stat.size > MAX_NOTE) return broken(name, `The note is larger than ${MAX_NOTE / 1024 / 1024} MB`, stat);
    const text = decode(await fs.promises.readFile(file));
    if (text === null) return broken(name, 'The file is not text', stat);
    return { ...parseNote(name, text), error: null, text, mtime: stat.mtimeMs };
  } catch (e) {
    return { ...broken(name, `The file cannot be read: ${WHY[e.code] ?? e.code ?? e.message}`, stat), code: e.code };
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

export async function readVault(root) {
  const index = createIndex();
  const names = await walk(root);
  index.setFiles(names);
  await readInto(index, root, names);
  return index;
}
