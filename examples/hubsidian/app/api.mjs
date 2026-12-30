export const root = new URLSearchParams(location.search).get('root') ?? '';
const url = (route, params) => `api/${route}?${new URLSearchParams({ root, ...params })}`;

export async function get(route, params) {
  const res = await fetch(url(route, params)).catch(() => null);
  if (!res) throw Object.assign(new Error('offline'), { code: 'offline' });
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body.code), { code: body.code });
  return body;
}

export const events = () => new EventSource(url('events'));

// A changed image gets a new address, so the page loads it again. The others keep theirs.
const versions = new Map();
export const imageUrl = (path) => url('image', { path, ...(versions.has(path) && { v: versions.get(path) }) });
export const imageChanged = (path) => versions.set(path, (versions.get(path) ?? 0) + 1);

const windows = /^[a-z]:[\\/]/i.test(root);
function fullPath(path) {
  const full = `${root.replace(/[\\/]+$/, '')}/${path}`;
  return windows ? full.replaceAll('/', '\\') : full;
}
export const obsidianUrl = (path) => `obsidian://open?path=${encodeURIComponent(fullPath(path))}`;
