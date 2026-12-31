// The pages of one session. They hear of changes in the drawings on their list, through one watcher for each folder that holds one.
// The watchers end a minute after the last page.
import fs from 'node:fs';
import path from 'node:path';
import { isSame, readDrawing } from './files.mjs';

const SETTLE_MS = 100;
const IDLE_MS = 60_000;
const AGAIN_MS = 1000;
const MAX_FAILURES = 10;
const rooms = new Map();

const existing = (folder) => (fs.existsSync(folder) || path.dirname(folder) === folder ? folder : existing(path.dirname(folder)));

function openRoom(id) {
  const pages = new Set();
  const touched = new Set();
  const failures = new Map();
  const watchers = new Map();
  // The hash of each drawing after the last write through the server.
  const written = new Map();
  // The path of each drawing, and whether its file was there.
  let followed = new Map();
  let followedRev = -1;
  let isClosed = false;
  let timer = null;
  let idle = null;

  const tell = (type, data) => {
    for (const page of pages) page(type, data);
  };

  async function settle() {
    timer = null;
    const files = [...touched];
    touched.clear();
    const all = await Promise.all(files.map(check));
    if (all.includes(true)) tell('collection', {});
  }

  // True when the file came or went.
  async function check(file) {
    let drawing;
    try {
      drawing = await readDrawing(file);
      failures.delete(file);
    } catch {
      // Another program holds the file, or it is a folder.
      const times = (failures.get(file) ?? 0) + 1;
      failures.set(file, times);
      if (times < MAX_FAILURES) touch(file);
      else failures.delete(file);
      return false;
    }
    if (!followed.has(file)) return false;
    // The watcher of a folder that is gone says nothing when a new one takes its place.
    if (!drawing && !fs.existsSync(path.dirname(file))) watch(path.dirname(file));
    const isOther = followed.get(file) !== !!drawing;
    followed.set(file, !!drawing);
    if (drawing && drawing.hash !== written.get(file)) tell('agent', { path: file });
    tell('changed', { path: file, hash: drawing?.hash ?? null });
    return isOther;
  }

  function touch(file) {
    if (isClosed) return;
    touched.add(file);
    timer ??= setTimeout(settle, SETTLE_MS);
  }

  const inFolder = (folder) => [...followed.keys()].filter((file) => path.dirname(file) === folder);

  function stop(folder) {
    watchers.get(folder)?.close();
    watchers.delete(folder);
  }

  // Until the folder is there, the nearest one above tells when it comes.
  function watch(folder) {
    stop(folder);
    const at = existing(folder);
    const again = () => {
      watch(folder);
      inFolder(folder).forEach(touch);
    };
    let watcher;
    try {
      watcher = fs.watch(at, (_type, name) => {
        if (at !== folder) return existing(folder) !== at && again();
        if (!fs.existsSync(folder)) return again();
        for (const file of inFolder(folder)) if (name === null || isSame(path.basename(file), name)) touch(file);
      });
    } catch {
      return retry();
    }
    // A folder that goes away ends its watcher.
    function retry() {
      setTimeout(() => !isClosed && inFolder(folder).length && again(), AGAIN_MS).unref();
    }
    watcher.on('error', () => {
      if (watchers.get(folder) !== watcher) return;
      stop(folder);
      retry();
    });
    watchers.set(folder, watcher);
  }

  function close() {
    isClosed = true;
    clearTimeout(timer);
    for (const folder of [...watchers.keys()]) stop(folder);
    rooms.delete(id);
  }

  return {
    tell,
    wrote(file, hash) {
      written.set(file, hash);
      tell('changed', { path: file, hash });
    },
    // An answer of the board can come late. Then the newer list stays.
    follow(files, rev) {
      if (rev < followedRev) return;
      followedRev = rev;
      followed = new Map(files.map((file) => [file, followed.get(file) ?? fs.existsSync(file)]));
      const folders = new Set(files.map((file) => path.dirname(file)));
      for (const folder of [...watchers.keys()]) if (!folders.has(folder)) stop(folder);
      for (const folder of folders) if (!watchers.has(folder)) watch(folder);
    },
    join(page) {
      clearTimeout(idle);
      pages.add(page);
      // An add-on that was added again starts its record from 0.
      followedRev = -1;
      return () => {
        pages.delete(page);
        if (!pages.size) idle = setTimeout(close, IDLE_MS).unref();
      };
    },
    // The page that came last, for work that only a browser can do.
    worker: () => [...pages].at(-1),
  };
}

export function roomOf(id) {
  if (!rooms.has(id)) rooms.set(id, openRoom(id));
  return rooms.get(id);
}

export const roomIfOpen = (id) => rooms.get(id);
