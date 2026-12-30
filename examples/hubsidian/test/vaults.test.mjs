import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { vaultOf } from '../vaults.mjs';

test('one vault opens once for all spellings of its path', async (t) => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hubsidian-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'Vault');
  for (const name of ['Vault', 'Other']) fs.mkdirSync(path.join(base, name, '.obsidian'), { recursive: true });
  const vault = await vaultOf(root);
  await vault.ready;
  const spellings = [root + path.sep];
  if (process.platform === 'win32') spellings.push(root.toLowerCase(), root.toUpperCase());
  try {
    fs.symlinkSync(root, path.join(base, 'linked'), 'junction');
    spellings.push(path.join(base, 'linked'));
  } catch {}
  for (const other of spellings) assert.equal(await vaultOf(other), vault, other);
  assert.notEqual(await vaultOf(path.join(base, 'Other')), vault);
  assert.deepEqual(await Promise.all([vaultOf(root), vaultOf(root)]), [vault, vault]);
});
