// Drawings on the disk: which paths can be one, how they are found, read and written.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDrawing } from './plugin/plugins/excalidraw/lib/scene.mjs';

const MAX_FOUND = 2000;
const SEARCH_MS = 5000;
const AT_ONCE = 32;
const RETRY_MS = [30, 80, 200, 400];
const IN_USE = new Set(['EBUSY', 'EPERM', 'EACCES']);

export const fail = (status, code, more) => Object.assign(new Error(code), { status, code, more });
export const hashOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
const isSkipped = (name) => name.startsWith('.') || name === 'node_modules';

// Another program can hold a file for a moment on Windows.
async function patient(run) {
  for (const ms of RETRY_MS) {
    try {
      return await run();
    } catch (e) {
      if (!IN_USE.has(e.code)) throw e;
      await new Promise((r) => setTimeout(r, ms));
    }
  }
  return run();
}

// The real path, also for a file or folder that is not there yet: the links above it are followed.
async function realPath(file) {
  try {
    return await fs.promises.realpath(file);
  } catch (e) {
    const parent = path.dirname(file);
    // A link that leads nowhere has no real path, and a write would follow it.
    const isLink = (await fs.promises.lstat(file).catch(() => null))?.isSymbolicLink();
    if (e.code !== 'ENOENT' || parent === file || isLink) throw fail(403, 'path');
    return path.join(await realPath(parent), path.basename(file));
  }
}

// Windows signs in to a server when it opens a path on it. A WSL folder is on this computer.
const isNetwork = (file) => /^[\\/]{2}(?!wsl(\$|\.localhost)[\\/])/i.test(file);

// The real path of a folder. `asked` can be relative to `base`.
export async function folderAt(base, asked) {
  const isFull = path.isAbsolute(asked ?? '');
  if (!asked || (!isFull && !base) || asked.includes('\0') || isNetwork(asked)) throw fail(400, 'folder');
  return realPath(isFull ? path.resolve(asked) : path.resolve(base, asked));
}

// The real path of a drawing. It says nothing about who may open it.
export async function drawingAt(base, asked) {
  if (!asked || asked.includes('\0') || isNetwork(asked) || !isDrawing(asked) || (!base && !path.isAbsolute(asked))) throw fail(403, 'path');
  const file = await realPath(path.resolve(base ?? '', asked));
  // On Windows a colon in a name opens another stream of the file.
  const hasStream = file.slice(path.parse(file).root.length).includes(':');
  if (hasStream || !isDrawing(file) || isNetwork(file)) throw fail(403, 'path');
  return file;
}

export function isInside(folder, file) {
  const name = path.relative(folder, file);
  return name !== '' && name !== '..' && !name.startsWith(`..${path.sep}`) && !path.isAbsolute(name);
}

const sameCase = (file) => (process.platform === 'win32' ? file.toLowerCase() : file);
export const isSame = (a, b) => sameCase(a) === sameCase(b);

// The drawings below the folders, the last changed first. `more`: the search stopped before its end.
export async function findDrawings(folders) {
  const end = Date.now() + SEARCH_MS;
  const files = [];
  let more = false;
  let level = folders.filter((folder) => !folders.some((other) => isInside(other, folder)));
  while (level.length) {
    const next = [];
    for (let n = 0; n < level.length; n += AT_ONCE) {
      more ||= files.length >= MAX_FOUND || Date.now() > end;
      if (more) break;
      const some = level.slice(n, n + AT_ONCE);
      const inside = await Promise.all(some.map((dir) => fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])));
      inside.forEach((entries, i) => {
        for (const entry of entries) {
          if (isSkipped(entry.name)) continue;
          const file = path.join(some[i], entry.name);
          if (entry.isDirectory()) next.push(file);
          else if (entry.isFile() && isDrawing(file)) files.push(file);
        }
      });
    }
    level = more ? [] : next;
  }
  const rows = await Promise.all(files.slice(0, MAX_FOUND).map(async (file) => ({ path: file, mtime: (await fs.promises.stat(file).catch(() => null))?.mtimeMs ?? 0 })));
  return { files: rows.sort((a, b) => b.mtime - a.mtime).map((row) => row.path), more };
}

// {text, hash}, or null when there is no such file.
export async function readDrawing(file) {
  try {
    const bytes = await patient(() => fs.promises.readFile(file));
    return { text: bytes.toString('utf8'), hash: hashOf(bytes) };
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw fail(503, 'read');
  }
}

const queues = new Map();

// One change at a time for each key, so nothing comes between the check and the write.
export function inTurn(key, run) {
  const turn = (queues.get(key) ?? Promise.resolve()).then(run);
  const end = turn.catch(() => {}).then(() => queues.get(key) === end && queues.delete(key));
  queues.set(key, end);
  return turn;
}

// Writes beside the file and renames, so a reader never gets half a drawing.
async function replaceFile(file, bytes) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(temp, bytes);
    await patient(() => fs.promises.rename(temp, file));
  } catch {
    await fs.promises.rm(temp, { force: true }).catch(() => {});
    throw fail(503, 'write');
  }
}

// `change` gets the drawing on the disk, or null, and gives the new text. It throws to stop the write.
export function writeDrawing(file, change) {
  return inTurn(file, async () => {
    const now = await readDrawing(file);
    const bytes = Buffer.from(change(now));
    const hash = hashOf(bytes);
    if (hash !== now?.hash) await replaceFile(file, bytes);
    return { hash };
  });
}
