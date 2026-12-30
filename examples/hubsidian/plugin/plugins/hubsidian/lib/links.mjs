// How Obsidian names and finds what a link points to. The server, the page and the commands all use this file.

export const keyOf = (path) => path.normalize('NFC').toLowerCase();
export const baseName = (path) => path.slice(path.lastIndexOf('/') + 1);
export const dirName = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const extName = (path) => /\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? '';
export const isNote = (path) => extName(path) === 'md';
export const isBase = (path) => extName(path) === 'base';
const FILE_TYPES = new Map(Object.entries({
  avif: 'image/avif', bmp: 'image/bmp', gif: 'image/gif', jpeg: 'image/jpeg', jpg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml', webp: 'image/webp',
  flac: 'audio/flac', m4a: 'audio/mp4', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', '3gp': 'audio/3gpp',
  mkv: 'video/x-matroska', mov: 'video/quicktime', mp4: 'video/mp4', ogv: 'video/ogg', webm: 'video/webm',
  pdf: 'application/pdf',
}));
// The type of a file that the page shows and is not a note, or undefined.
export const typeOf = (path) => FILE_TYPES.get(extName(path));
export const isImage = (path) => typeOf(path)?.startsWith('image/') === true;
export const noteName = (path) => baseName(path).replace(/\.md$/i, '');
export const isExternal = (href) => /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(href);

// The inside of `[[...]]`. A table cell writes the bar as `\|`.
export function splitWikilink(inner) {
  const bar = inner.search(/\\?\|/);
  const target = bar < 0 ? inner : inner.slice(0, bar);
  const text = bar < 0 ? '' : inner.slice(bar).replace(/^\\?\|/, '').replaceAll('\\|', '|').trim();
  return { ...splitTarget(target), text };
}

function splitTarget(target) {
  const hash = target.indexOf('#');
  return hash < 0 ? { path: target.trim(), sub: '' } : { path: target.slice(0, hash).trim(), sub: target.slice(hash + 1).trim() };
}

// The address of a Markdown link. It is split first: `%23` is a `#` in the name.
export function splitHref(href) {
  const decode = (text) => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  const { path, sub } = splitTarget(href);
  return { path: decode(path), sub: decode(sub) };
}

function join(dir, relative) {
  const parts = dir ? dir.split('/') : [];
  for (const part of relative.split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

export function createResolver(paths) {
  const byPath = new Map();
  const byName = new Map();
  for (const path of paths) {
    const key = keyOf(path);
    if (!byPath.has(key)) byPath.set(key, path);
    const name = baseName(key);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push({ key, path });
  }

  function find(link, from) {
    const dir = keyOf(dirName(from));
    if (/^\.\.?\//.test(link)) {
      const joined = join(dir, link);
      return joined === null ? undefined : byPath.get(joined);
    }
    if (link.startsWith('/')) return byPath.get(link.slice(1));
    const exact = byPath.get(link);
    if (exact) return exact;
    const near = (key) => (dir === '' || key.startsWith(`${dir}/`) ? 0 : 1);
    const order = (a, b) => near(a.key) - near(b.key) || a.key.length - b.key.length || (a.key < b.key ? -1 : 1);
    const same = (byName.get(baseName(link)) ?? []).filter((c) => c.key.endsWith(`/${link}`));
    return same.length ? same.reduce((a, b) => (order(a, b) <= 0 ? a : b)).path : undefined;
  }

  // The path of the file that a link in the note `from` opens, or null.
  return function resolve(link, from = '') {
    if (!link) return from || null;
    const key = keyOf(link.replaceAll('\\', '/'));
    return (key.endsWith('.md') ? undefined : find(`${key}.md`, from)) ?? find(key, from) ?? null;
  };
}

// The note a vault opens on, or null.
export const indexOf = (resolve) => resolve('/index.md') ?? resolve('/project.md');

const plain = (text) => keyOf(text).replace(/[!"#$%&()*+,.:;<=>?@^_`{|}~/[\]\\]/g, ' ').replace(/\s+/g, ' ').trim();

// The heading that `Heading` or `Heading#Subheading` names, from a list of {level, text}.
export function findHeading(headings, sub) {
  let from = 0;
  let level = 0;
  let found = null;
  for (const part of sub.split('#').map(plain).filter(Boolean)) {
    found = null;
    for (let i = from; i < headings.length && !(level && headings[i].level <= level); i++) {
      if (plain(headings[i].text) !== part) continue;
      found = headings[i];
      from = i + 1;
      break;
    }
    if (!found) return null;
    level = found.level;
  }
  return found;
}

// What `#Heading` or `#^block` names in a note, as {line, level} for a heading and {line, block} for a block, or null.
export function findTarget({ headings, blocks }, sub) {
  if (!sub.startsWith('^')) return findHeading(headings, sub);
  const id = sub.slice(1).toLowerCase();
  return Object.hasOwn(blocks, id) ? { line: blocks[id], block: id } : null;
}
