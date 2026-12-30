import { tidyPath } from './vault-path.mjs';

const address = new URLSearchParams(location.search);
export const root = tidyPath(address.get('vault') ?? '');
export const project = address.get('project') ?? '';

// With `list` in the address, the page shows the vaults while `vault` stays the one in use.
export const inList = address.has('list');
export function showList(yes) {
  if (yes) address.set('list', '');
  else address.delete('list');
  location.replace(`?${address}`);
}

function url(route, params) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries({ root, ...params })) for (const item of [value].flat()) query.append(key, item);
  return `api/${route}?${query}`;
}

async function ask(address, options) {
  const res = await fetch(address, options).catch(() => null);
  if (!res) throw Object.assign(new Error('offline'), { code: 'offline' });
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body.code), { code: body.code });
  return body;
}

export const get = (route, params) => ask(url(route, params));
export const post = (route, body) => ask(`api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const events = () => new EventSource(url('events'));

// A changed file gets a new address, so the page loads it again. The others keep theirs.
const versions = new Map();
export const fileUrl = (path) => url('file', { path, ...(versions.has(path) && { v: versions.get(path) }) });
export const fileChanged = (path) => versions.set(path, (versions.get(path) ?? 0) + 1);
