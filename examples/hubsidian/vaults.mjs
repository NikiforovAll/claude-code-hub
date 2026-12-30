// The vaults that a page has open. A vault is read once, then follows its files, and is dropped after its last page closes.
import fs from 'node:fs';
import path from 'node:path';
import { fileIn, forEach, isHidden, readInto, readNote, walk } from './plugin/plugins/hubsidian/lib/files.mjs';
import { isNote } from './plugin/plugins/hubsidian/lib/links.mjs';
import { createIndex } from './plugin/plugins/hubsidian/lib/vault.mjs';

const SETTLE_MS = 50;
const IDLE_MS = 30_000;
const RETRY_MS = [100, 300, 1000, 3000];
const LOCKED = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOENT']);

export const fail = (status, code) => Object.assign(new Error(code), { status, code });

// The folder of a vault, from what the page asks for. `.obsidian` tells a vault from any other folder of the user.
async function rootOf(asked) {
  if (!asked || !path.isAbsolute(asked) || asked.includes('\0')) throw fail(400, 'root');
  const root = path.resolve(asked);
  if (/^\\\\(?!wsl(\$|\.localhost)\\)/i.test(root)) throw fail(400, 'network');
  const stat = await fs.promises.stat(root).catch(() => null);
  if (!stat?.isDirectory()) throw fail(404, 'folder');
  if (!(await fs.promises.stat(path.join(root, '.obsidian')).catch(() => null))?.isDirectory()) throw fail(403, 'vault');
  return root;
}

const vaults = new Map();

function openVault(root) {
  const index = createIndex();
  const pages = new Set();
  const dirty = new Set();
  let rescan = false;
  let timer = null;
  let watcher = null;
  let idle = null;
  let busy = Promise.resolve();
  const retries = new Map();
  const waits = new Set();

  const tell = (event) => {
    for (const page of pages) page(event);
  };

  function watch() {
    watcher = fs.watch(root, { recursive: true }, (_, file) => {
      const name = file?.replaceAll('\\', '/');
      if (name && isHidden(name)) return;
      if (name) dirty.add(name);
      else rescan = true;
      timer ??= setTimeout(settle, SETTLE_MS);
    });
    watcher.on('error', () => close({ gone: true }));
  }

  function retry(name) {
    const n = retries.get(name) ?? 0;
    if (n >= RETRY_MS.length) return retries.delete(name);
    retries.set(name, n + 1);
    const wait = setTimeout(() => {
      waits.delete(wait);
      dirty.add(name);
      timer ??= setTimeout(settle, 0);
    }, RETRY_MS[n]);
    waits.add(wait);
  }

  async function update() {
    const names = [...dirty];
    dirty.clear();
    const all = rescan;
    rescan = false;
    const changed = new Set();
    let moved = false;
    const drop = (name) => {
      for (const file of [...index.files]) {
        if (file !== name && !file.startsWith(`${name}/`)) continue;
        index.remove(file);
        changed.add(file);
        moved = true;
      }
    };
    const read = async (name) => {
      const note = isNote(name) ? await readNote(root, name) : null;
      if (note?.error && LOCKED.has(note.code)) {
        retry(name);
        if (index.notes.get(name)?.error === null) return;
      } else retries.delete(name);
      moved ||= !index.files.has(name);
      index.set(name, note);
      changed.add(name);
    };
    if (all) {
      const now = new Set(await walk(root));
      for (const file of [...index.files]) if (!now.has(file)) drop(file);
      await forEach(now, async (file) => {
        const stat = isNote(file) && index.notes.has(file) ? await fs.promises.stat(path.join(root, file)).catch(() => null) : null;
        if (!stat || stat.mtimeMs !== index.notes.get(file).mtime) await read(file);
      });
    }
    await forEach(names, async (name) => {
      const stat = await fs.promises.lstat(path.join(root, name)).catch(() => null);
      if (!stat) drop(name);
      else if (stat.isDirectory()) {
        const inside = new Set(await walk(root, name).catch(() => []));
        for (const file of [...index.files]) if (file.startsWith(`${name}/`) && !inside.has(file)) drop(file);
        await forEach([...inside].filter((file) => !index.files.has(file)), read);
      } else if (await fileIn(root, name)) await read(name);
    });
    if (!fs.existsSync(root)) return close({ gone: true });
    if (changed.size) tell({ changed: [...changed], moved });
  }

  function settle() {
    timer = null;
    busy = busy.then(update).catch(() => close({ gone: true }));
  }

  function close(event) {
    clearTimeout(timer);
    clearTimeout(idle);
    for (const wait of waits) clearTimeout(wait);
    watcher?.close();
    if (vaults.get(root) === vault) vaults.delete(root);
    if (event) tell(event);
  }

  function rest() {
    clearTimeout(idle);
    if (!pages.size) idle = setTimeout(close, IDLE_MS).unref();
  }

  // The watch starts first, so a change during the first read is seen.
  const listed = (async () => {
    watch();
    index.setFiles(await walk(root));
  })();
  const ready = listed.then(() => readInto(index, root, [...index.files]));
  busy = ready.catch(() => {});
  listed.catch(() => close({ gone: true }));

  const vault = {
    root,
    index,
    listed,
    ready,
    join(page) {
      pages.add(page);
      clearTimeout(idle);
      return () => {
        pages.delete(page);
        rest();
      };
    },
  };
  rest();
  return vault;
}

export async function vaultOf(asked) {
  const root = await rootOf(asked);
  if (!vaults.has(root)) vaults.set(root, openVault(root));
  return vaults.get(root);
}
