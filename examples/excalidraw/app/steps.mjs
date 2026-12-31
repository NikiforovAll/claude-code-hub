// Splits what the agent added into the steps in which the page shows it. Pure: no DOM, no Excalidraw.

import { byId, linksOf } from './merge.mjs';

const rankOf = (e) => (e.type === 'frame' || e.type === 'magicframe' ? 0 : e.startBinding || e.endBinding ? 2 : 1);

/**
 * A shape comes after all that it links to, because a merge cuts a link to a shape that is not there.
 * @returns lists of shapes. Empty when the new shapes cannot wait: one that was there before links to them.
 */
export function stepsOf(base, theirs, max = Number.POSITIVE_INFINITY) {
  const was = new Set(base.map((e) => e.id));
  const fresh = byId(theirs.filter((e) => !was.has(e.id)));
  if (theirs.some((e) => was.has(e.id) && linksOf(e).some((id) => fresh.has(id)))) return [];
  const steps = new Map();
  const labels = [];
  for (const e of [...fresh.values()].sort((a, b) => rankOf(a) - rankOf(b))) {
    if (fresh.has(e.containerId)) labels.push(e);
    else steps.set(e.id, [e]);
  }
  for (const label of labels) {
    if (!steps.has(label.containerId)) return [];
    steps.get(label.containerId).push(label);
  }
  const all = [...steps.values()];
  const size = Math.ceil(all.length / max) || 1;
  return Array.from({ length: Math.ceil(all.length / size) }, (_, n) => all.slice(n * size, (n + 1) * size).flat());
}
