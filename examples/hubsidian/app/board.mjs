import { project, root } from './api.mjs';
import { tidyPath } from './vault-path.mjs';

export const addon = globalThis.CckAddon.connect();

let shared = '';
const onShared = [];
addon.onSettings((_, { vault }) => {
  const now = tidyPath(vault?.project ?? '');
  if (now === shared) return;
  shared = now;
  for (const fn of onShared) fn();
});

// The vault of the whole project, or ''. `fn` runs when it changes.
export const sharedVault = () => shared;
export const onSharedVault = (fn) => onShared.push(fn);

// Sets the vault of this session, or clears it with ''. The board loads the page again when another vault is then in use.
// Gives {error}, or {same} when the vault in use did not change.
export async function setVault(vault) {
  if (parent === window) {
    location.search = new URLSearchParams({ project, vault });
    return {};
  }
  const { ok, errors, values } = await addon.setSettings({ vault });
  return ok ? { same: tidyPath(values.vault.value ?? '') === root } : { error: errors[0].message };
}
