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

const VAULT = 'hubsidian-vault:';
const MAX_VAULTS = 50;

// What the page remembers about a vault between visits: {at, note, list, outline, folded}.
export function memoryOf(root) {
  const key = VAULT + root;
  return {
    read: () => read('localStorage', key) ?? {},
    change(values) {
      const old = read('localStorage', key);
      const saved = write('localStorage', key, { ...old, ...values, at: Date.now() });
      if (old || !saved) return;
      const others = keys('localStorage', VAULT).filter((k) => k !== key).map((k) => [k, read('localStorage', k)?.at ?? 0]);
      for (const [k] of others.sort((a, b) => b[1] - a[1]).slice(MAX_VAULTS - 1)) write('localStorage', k, null);
    },
  };
}
