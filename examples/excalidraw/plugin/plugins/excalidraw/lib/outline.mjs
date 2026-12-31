// A drawing as short text: one line for each shape.
import { shapesOf } from './scene.mjs';

const MAX_TEXT = 80;
const near = (n) => Math.round(Number(n) || 0);
const short = (text) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return JSON.stringify(line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT)}…` : line);
};

export function outline(scene) {
  const shapes = shapesOf(scene);
  const labels = new Map(shapes.filter((e) => e.type === 'text' && e.containerId).map((e) => [e.containerId, e]));
  const ids = new Set(shapes.map((e) => e.id));
  const lines = [];
  for (const e of shapes) {
    if (e.type === 'text' && ids.has(e.containerId)) continue;
    const parts = [e.id, e.type];
    const label = e.type === 'text' ? e : labels.get(e.id);
    if (label) parts.push(short(label.originalText ?? label.text));
    if (e.type === 'frame' && e.name) parts.push(short(e.name));
    if (e.type === 'arrow' || e.type === 'line') {
      const [from, to] = [e.startBinding?.elementId, e.endBinding?.elementId];
      if (from || to) parts.push(`${from ?? '?'} -> ${to ?? '?'}`);
    }
    parts.push(`at ${near(e.x)},${near(e.y)}`, `${near(e.width)}x${near(e.height)}`);
    if (e.frameId) parts.push(`in ${e.frameId}`);
    if (e.link) parts.push(`link ${String(e.link).slice(0, 200)}`);
    if (label && label !== e) parts.push(`label ${label.id}`);
    lines.push(parts.join(' '));
  }
  return lines;
}
