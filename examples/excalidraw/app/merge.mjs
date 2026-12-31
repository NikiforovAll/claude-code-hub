// Merges the drawing in the editor with the one on the disk, shape by shape. Pure: no DOM, no Excalidraw.

// These say how a shape was stored, not what it looks like. `boundElements` follows from the arrows and the labels.
const NOT_CONTENT = new Set(['version', 'versionNonce', 'updated', 'index', 'seed', 'boundElements']);

export const contentOf = (element) =>
  JSON.stringify(element, (key, value) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
    const keys = Object.keys(value).sort();
    return Object.fromEntries((value === element ? keys.filter((k) => !NOT_CONTENT.has(k)) : keys).map((k) => [k, value[k]]));
  });

export const byId = (elements) => new Map(elements.map((e) => [e.id, e]));
const nonce = () => Math.floor(Math.random() * 2 ** 31);
export const changed = (element, change) => ({ ...element, ...change, version: (element.version ?? 0) + 1, versionNonce: nonce() });

export const isOther = (a, b) => a !== b && contentOf(a) !== contentOf(b);

// What the editor holds when it equals the file: {version, content} for each shape.
// `old` is an earlier snapshot: a shape with the same version has the same content.
export const snapshot = (elements, old = new Map()) =>
  new Map(
    elements
      .filter((e) => !e.isDeleted)
      .map((e) => [e.id, old.get(e.id)?.version === e.version ? old.get(e.id) : { version: e.version, content: contentOf(e) }]),
  );

// The user changed this shape after the last snapshot. A new version with the same content is no change.
export function isTouched(element, was) {
  if (!was) return !element.isDeleted;
  if (element.isDeleted) return true;
  return element.version !== was.version && contentOf(element) !== was.content;
}

export function isChanged(elements, synced) {
  let known = 0;
  for (const element of elements) {
    if (isTouched(element, synced.get(element.id))) return true;
    if (synced.has(element.id)) known++;
  }
  return known < synced.size;
}

// A file has the shown `text` and the `originalText` without line breaks. An agent often changes only one of them.
function withBothTexts(element, was) {
  if (element.type !== 'text' || typeof element.text !== 'string') return element;
  const plain = (text) => text?.replace(/\s+/g, '');
  if (element.originalText === undefined || plain(element.originalText) === plain(element.text)) return element;
  const onlyOriginal = was && was.text === element.text && was.originalText !== element.originalText;
  return onlyOriginal ? { ...element, text: element.originalText } : { ...element, originalText: element.text };
}

// The shapes of a file, without what is not a shape. `base` are the shapes of the file before.
export function readable(elements, base = []) {
  const was = byId(base);
  return (Array.isArray(elements) ? elements : [])
    .filter((e) => e !== null && typeof e === 'object' && !Array.isArray(e) && typeof e.type === 'string')
    .map((e) => withBothTexts(e, was.get(e.id)));
}

// `ids` in the order of `first`, and each other id after the one it follows in `then`.
function mixOrder(first, then) {
  const order = [...first];
  const seen = new Set(order);
  let before = null;
  for (const id of then) {
    if (!seen.has(id)) {
      order.splice(before === null ? 0 : order.indexOf(before) + 1, 0, id);
      seen.add(id);
    }
    before = id;
  }
  return order;
}

/**
 * @param base    shapes of the last file text that the page read or wrote
 * @param synced  `snapshot` of the editor at that time
 * @param mine    shapes in the editor, with the deleted ones
 * @param theirs  shapes of the new file text
 * @param busy    ids of the shapes that the user edits now
 * @returns {elements, added, changed, removed, conflicts, isRepaired}: the new shapes of the editor, what the file did, as ids,
 *   and whether a shape lost a link to one that is gone
 */
export function merge({ base, synced, mine, theirs, busy = new Set() }) {
  const was = byId(base);
  const own = byId(mine);
  const their = byId(theirs);
  const result = new Map();
  const marks = { added: [], changed: [], removed: [], conflicts: [] };

  for (const id of new Set([...own.keys(), ...their.keys()])) {
    const b = was.get(id);
    const m = own.get(id);
    const t = their.get(id);
    const touched = m && isTouched(m, synced.get(id));
    const isTheirChange = t ? !b || isOther(t, b) : !!b;

    if (!m) {
      // The editor dropped it, so the user deleted it. A change by the agent does not bring it back.
      if (b) isTheirChange && t && marks.conflicts.push(id);
      else {
        result.set(id, t);
        marks.added.push(id);
      }
    } else if (!isTheirChange) result.set(id, m);
    else if (touched || busy.has(id)) {
      result.set(id, m);
      const isSame = t ? !isOther(t, m) : m.isDeleted;
      if (!isSame) marks.conflicts.push(id);
    } else if (t) {
      result.set(id, changed({ ...t, version: m.version }, {}));
      marks[b ? 'changed' : 'added'].push(id);
    } else {
      result.set(id, m.isDeleted ? m : changed(m, { isDeleted: true }));
      marks.removed.push(id);
    }
  }

  const ids = (list) => list.map((e) => e.id);
  const common = ids(base).filter((id) => their.has(id));
  const isReordered = ids(theirs).filter((id) => was.has(id)).some((id, i) => id !== common[i]);
  const order = isReordered ? mixOrder(ids(theirs), ids(mine)) : mixOrder(ids(mine), ids(theirs));
  const elements = order.filter((id) => result.has(id)).map((id) => result.get(id));
  return { ...repairLinks(elements, new Set(marks.removed), synced), ...marks };
}

// The keys of the file's settings that the editor takes over. A key that the user changed stays.
export const mergeState = ({ base, synced, mine, theirs }) =>
  Object.keys(theirs).filter((k) => theirs[k] !== undefined && theirs[k] !== base[k] && mine[k] === synced[k]);

const sameLinks = (a, b) => a.length === b.length && a.every((x) => b.some((y) => y.id === x.id && y.type === x.type));

// The ids of the shapes that this one hangs on. `repairLinks` cuts each of these links when its shape is gone.
export const linksOf = (e) => [e.containerId, e.frameId, e.startBinding?.elementId, e.endBinding?.elementId].filter(Boolean);

// Makes arrows, labels and frames agree about what belongs together, after one side removed something.
function repairLinks(elements, removed, synced) {
  const live = byId(elements.filter((e) => !e.isDeleted));
  const boundTo = new Map();
  let isRepaired = false;
  const link = (to, id, type) => boundTo.set(to, [...(boundTo.get(to) ?? []), { id, type }]);

  const fixed = elements.map((element) => {
    if (element.isDeleted) return element;
    const change = {};
    if (element.type === 'text' && element.containerId) {
      if (live.has(element.containerId)) link(element.containerId, element.id, 'text');
      else if (removed.has(element.containerId) && !isTouched(element, synced.get(element.id))) {
        live.delete(element.id);
        removed.add(element.id);
        isRepaired = true;
        return changed(element, { isDeleted: true });
      } else change.containerId = null;
    }
    for (const end of ['startBinding', 'endBinding']) {
      const to = element[end]?.elementId;
      if (!to) continue;
      if (live.has(to)) link(to, element.id, element.type);
      else change[end] = null;
    }
    if (element.frameId && !live.has(element.frameId)) change.frameId = null;
    if (!Object.keys(change).length) return element;
    isRepaired = true;
    return changed(element, change);
  });

  const linked = fixed.map((element) => {
    if (element.isDeleted) return element;
    const links = boundTo.get(element.id) ?? [];
    return sameLinks(element.boundElements ?? [], links) ? element : changed(element, { boundElements: links });
  });
  return { elements: linked, isRepaired };
}
