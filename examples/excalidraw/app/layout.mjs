// Where shapes go: boxes on a grid, arrows between boxes, labels in the middle. Pure: no DOM, no Excalidraw.
import { changed } from './merge.mjs';

export const BOX_TYPES = new Set(['rectangle', 'ellipse', 'diamond']);
export const BOX = { width: 200, height: 80 };
const SPACE = { x: 160, y: 100 };
const ARROW_GAP = 5;
const SIDE_BY_SIDE = 28;
const LABEL_PADDING = 5;
const STYLE = ['backgroundColor', 'strokeColor', 'strokeStyle', 'fontSize', 'link'];
const KEYS = {
  box: ['type', 'id', 'label', 'x', 'y', 'width', 'height', ...STYLE],
  text: ['type', 'id', 'text', 'x', 'y', ...STYLE],
  arrow: ['type', 'id', 'from', 'to', 'label', ...STYLE],
};
const NUMBERS = new Set(['x', 'y', 'width', 'height', 'fontSize']);

export const kindOf = (shape) => (BOX_TYPES.has(shape.type ?? 'rectangle') ? 'box' : shape.type);

// Says what is wrong with shapes in the short format. `old` are the shapes in the drawing.
export function shapeErrors(shapes, old = []) {
  if (!Array.isArray(shapes) || !shapes.length) return ['Give a list of shapes: [{"id": "api", "label": "API"}, {"type": "arrow", "from": "api", "to": "db"}]'];
  const errors = [];
  const ids = new Set(old.map((e) => e.id));
  const boxes = new Set(old.filter((e) => BOX_TYPES.has(e.type)).map((e) => e.id));
  for (const [n, shape] of shapes.entries()) {
    const at = `Shape ${n + 1}${shape?.id ? ` (${shape.id})` : ''}`;
    if (!shape || typeof shape !== 'object') {
      errors.push(`${at}: is not an object`);
      continue;
    }
    const kind = kindOf(shape);
    if (!Object.hasOwn(KEYS, kind)) {
      errors.push(`${at}: type must be rectangle, ellipse, diamond, text or arrow`);
      continue;
    }
    for (const [key, value] of Object.entries(shape)) {
      if (!KEYS[kind].includes(key)) errors.push(`${at}: unknown key ${key}. Known: ${KEYS[kind].join(', ')}`);
      else if (typeof value !== (NUMBERS.has(key) ? 'number' : 'string')) errors.push(`${at}: ${key} must be a ${NUMBERS.has(key) ? 'number' : 'string'}`);
    }
    if (kind === 'text' && !shape.text) errors.push(`${at}: needs text`);
    if ((shape.x === undefined) !== (shape.y === undefined)) errors.push(`${at}: give both x and y, or none`);
    if (shape.width <= 0 || shape.height <= 0) errors.push(`${at}: width and height must be more than 0`);
    if (shape.id && ids.has(shape.id)) errors.push(`${at}: the id is already used`);
    if (shape.id) ids.add(shape.id);
    if (shape.id && kind === 'box') boxes.add(shape.id);
  }
  for (const [n, shape] of shapes.entries()) {
    if (shape?.type !== 'arrow') continue;
    for (const end of ['from', 'to']) {
      if (!shape[end]) errors.push(`Shape ${n + 1}: an arrow needs ${end}`);
      else if (!boxes.has(shape[end])) errors.push(`Shape ${n + 1}: ${end} names ${shape[end]}, which is no box here or in the drawing`);
    }
    if (shape.from && shape.from === shape.to) errors.push(`Shape ${n + 1}: from and to are the same box`);
  }
  return errors;
}

export function boundsOf(elements) {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const e of elements) {
    const points = e.points ?? [[0, 0], [e.width ?? 0, e.height ?? 0]];
    for (const [x, y] of points) {
      left = Math.min(left, e.x + x);
      right = Math.max(right, e.x + x);
      top = Math.min(top, e.y + y);
      bottom = Math.max(bottom, e.y + y);
    }
  }
  return left === Infinity ? null : { left, top, right, bottom };
}

// Where new shapes start: to the right of what is there.
export function originBeside(elements) {
  const bounds = boundsOf(elements);
  return bounds ? { x: Math.ceil((bounds.right + SPACE.x) / 20) * 20, y: Math.round(bounds.top / 20) * 20 } : { x: 0, y: 0 };
}

// Gives the boxes without a position one on a grid.
export function placeOnGrid(boxes, origin) {
  const free = boxes.filter((b) => b.x === undefined);
  const columns = Math.ceil(Math.sqrt(free.length));
  const wide = Math.max(...free.map((b) => b.width)) + SPACE.x;
  const high = Math.max(...free.map((b) => b.height)) + SPACE.y;
  return boxes.map((b) => {
    if (b.x !== undefined) return b;
    const n = free.indexOf(b);
    return { ...b, x: origin.x + (n % columns) * wide, y: origin.y + Math.floor(n / columns) * high };
  });
}

const centerOf = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

// How far one goes from a point near the center of a box, in the direction (dx, dy), until its outline.
function toOutline(box, from, dx, dy) {
  const c = centerOf(box);
  const [px, py] = [from.x - c.x, from.y - c.y];
  const [w, h] = [box.width / 2, box.height / 2];
  if (box.type === 'ellipse') {
    const [a, b, k] = [(dx / w) ** 2 + (dy / h) ** 2, (px * dx) / w ** 2 + (py * dy) / h ** 2, (px / w) ** 2 + (py / h) ** 2 - 1];
    return (-b + Math.sqrt(Math.max(0, b * b - a * k))) / a;
  }
  if (box.type === 'diamond') {
    // The nearest of the four sides |x|/w + |y|/h = 1 that lies ahead.
    const sides = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([sx, sy]) => [1 - (sx * px) / w - (sy * py) / h, (sx * dx) / w + (sy * dy) / h]);
    return Math.min(...sides.filter(([, speed]) => speed > 1e-9).map(([room, speed]) => room / speed));
  }
  const ahead = [];
  if (dx) ahead.push((Math.sign(dx) * w - px) / dx);
  if (dy) ahead.push((Math.sign(dy) * h - py) / dy);
  return Math.min(...ahead);
}

// A straight arrow from the outline of one box to that of the other. `side` moves it off the line between the centers.
export function arrowBetween(from, to, side = 0) {
  const [a, b] = [centerOf(from), centerOf(to)];
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const [dx, dy] = [(b.x - a.x) / length, (b.y - a.y) / length];
  const most = Math.min(from.width, from.height, to.width, to.height) / 2.5;
  const off = Math.max(-most, Math.min(most, side));
  for (const p of [a, b]) {
    p.x -= dy * off;
    p.y += dx * off;
  }
  let start = toOutline(from, a, dx, dy) + ARROW_GAP;
  let end = length - toOutline(to, b, -dx, -dy) - ARROW_GAP;
  // The boxes touch or overlap.
  if (!(end - start > 1)) [start, end] = [0, length];
  const width = dx * (end - start);
  const height = dy * (end - start);
  return { x: a.x + dx * start, y: a.y + dy * start, points: [[0, 0], [width, height]], width: Math.abs(width), height: Math.abs(height) };
}

// The `side` of each arrow, so that arrows between the same two boxes do not cover each other.
export function sidesOf(arrows) {
  const pairs = new Map();
  for (const arrow of arrows) {
    const key = JSON.stringify([arrow.from, arrow.to].sort());
    pairs.set(key, [...(pairs.get(key) ?? []), arrow]);
  }
  const sides = new Map();
  for (const same of pairs.values()) {
    for (const [n, arrow] of same.entries()) {
      const side = (n - (same.length - 1) / 2) * SIDE_BY_SIDE;
      sides.set(arrow, arrow.from < arrow.to ? side : -side);
    }
  }
  return sides;
}

const ROOM_FOR_LABEL = { ellipse: Math.SQRT1_2, diamond: 0.5 };

function middleOf(arrow) {
  const n = arrow.points.length;
  const [a, b] = n % 2 ? [arrow.points[(n - 1) / 2], arrow.points[(n - 1) / 2]] : [arrow.points[n / 2 - 1], arrow.points[n / 2]];
  return { x: arrow.x + (a[0] + b[0]) / 2, y: arrow.y + (a[1] + b[1]) / 2 };
}

function placeLabel(label, box) {
  if (box.points) {
    const m = middleOf(box);
    return { x: m.x - label.width / 2, y: m.y - label.height / 2 };
  }
  const along = (at, size, own, align) => {
    if (align === 'left' || align === 'top') return at + LABEL_PADDING;
    if (align === 'right' || align === 'bottom') return at + size - own - LABEL_PADDING;
    return at + (size - own) / 2;
  };
  return { x: along(box.x, box.width, label.width, label.textAlign), y: along(box.y, box.height, label.height, label.verticalAlign) };
}

/**
 * After the file changed: a box that moved takes its label and its arrows along, and a longer label makes its box higher.
 * @param ids     the shapes that the file changed
 * @param before  the shapes of the editor before the change, by id
 */
export function followChanges(elements, ids, before) {
  const all = new Map(elements.map((e) => [e.id, e]));
  const live = (id) => (all.get(id)?.isDeleted ? undefined : all.get(id));
  const labelOf = (e) => (e.boundElements ?? []).filter((b) => b.type === 'text').map((b) => live(b.id)).find(Boolean);
  const change = (e, to) => {
    if (Object.entries(to).some(([k, v]) => (typeof v === 'number' ? Math.abs(v - e[k]) > 0.5 : JSON.stringify(v) !== JSON.stringify(e[k])))) all.set(e.id, changed(e, to));
  };
  const isMoved = (box) => {
    const was = before.get(box.id);
    return !!was && ['x', 'y', 'width', 'height'].some((k) => was[k] !== box[k]);
  };

  const boxes = new Set();
  for (const id of ids) {
    const element = live(id);
    if (element) boxes.add(element.type === 'text' && element.containerId ? element.containerId : id);
  }
  const arrows = new Set();
  for (const id of boxes) {
    const box = live(id);
    if (!box) continue;
    if (box.type === 'arrow') {
      arrows.add(id);
      continue;
    }
    const label = labelOf(box);
    if (label && !box.angle) {
      const needs = (label.height + LABEL_PADDING * 2) / (ROOM_FOR_LABEL[box.type] ?? 1);
      if (needs > box.height) change(box, { height: needs });
      change(label, placeLabel(label, live(id)));
    }
    if (isMoved(live(id))) for (const b of box.boundElements ?? []) if (b.type === 'arrow') arrows.add(b.id);
  }
  for (const id of arrows) {
    const arrow = live(id);
    if (!arrow?.points || arrow.points.length < 2) continue;
    const [from, to] = [live(arrow.startBinding?.elementId), live(arrow.endBinding?.elementId)];
    const isOwnChange = ids.has(id);
    if (!isOwnChange && !arrow.elbowed && ![from, to].some((b) => b?.angle)) {
      if (from && to && arrow.points.length === 2) change(arrow, arrowBetween(from, to));
      else change(arrow, moveEnds(arrow, from, to, before));
    }
    const label = labelOf(arrow);
    if (label) change(label, placeLabel(label, live(id)));
  }
  return elements.map((e) => all.get(e.id));
}

function moveEnds(arrow, from, to, before) {
  const shift = (box) => {
    const was = box && before.get(box.id);
    if (!was) return [0, 0];
    const [a, b] = [centerOf(was), centerOf(box)];
    return [b.x - a.x, b.y - a.y];
  };
  const [first, last] = [shift(from), shift(to)];
  const end = arrow.points.length - 1;
  const points = arrow.points.map(([x, y], n) => {
    const [dx, dy] = n === 0 ? first : n === end ? last : [0, 0];
    return [x + dx - first[0], y + dy - first[1]];
  });
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
  return { x: arrow.x + first[0], y: arrow.y + first[1], points, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}
