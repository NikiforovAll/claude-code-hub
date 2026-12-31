// The work that needs a browser: pictures, and shapes from Mermaid or from the short format.
import { convertToExcalidrawElements, exportToBlob, mermaidToExcalidraw } from '../vendor/entry.js';
import { arrowBetween, BOX, BOX_TYPES, boundsOf, kindOf, originBeside, placeOnGrid, shapeErrors, sidesOf } from './layout.mjs';

const SCALE = 2;
const MAX_SIDE = 4000;

const picture = (elements, files, background) =>
  exportToBlob({
    elements,
    files,
    mimeType: 'image/png',
    exportPadding: 20,
    appState: { exportBackground: true, viewBackgroundColor: background ?? '#ffffff' },
    getDimensions(width, height) {
      const scale = Math.min(SCALE, MAX_SIDE / Math.max(width, height));
      return { width: width * scale, height: height * scale, scale };
    },
  });

// {png, missing}. With `ids`, only these shapes with their labels, and what is in a named frame.
export async function view({ elements, files, background }, ids) {
  const all = elements.filter((e) => !e.isDeleted);
  if (!all.length) throw new Error('The drawing is empty');
  if (!ids?.length) return { png: await picture(all, files, background), missing: [] };
  const wanted = new Set(ids);
  const shown = all.filter((e) => wanted.has(e.id) || wanted.has(e.containerId) || wanted.has(e.frameId));
  const missing = ids.filter((id) => !all.some((e) => e.id === id));
  if (!shown.length) throw new Error(`No shape has these ids: ${missing.join(', ')}. \`outline\` prints the ids`);
  return { png: await picture(shown, files, background), missing };
}

const loaded = new Set();

// Excalidraw measures text only right when its font is there. A picture of the characters loads it.
export async function loadFonts(text) {
  const fresh = [...new Set(text.replace(/\s+/g, ''))].filter((c) => !loaded.has(c));
  if (!fresh.length) return;
  await picture(convertToExcalidrawElements([{ type: 'text', x: 0, y: 0, text: fresh.join('') }]), {});
  for (const c of fresh) loaded.add(c);
}

const styleOf = ({ backgroundColor, strokeColor, strokeStyle, link }) => ({
  ...(backgroundColor && { backgroundColor, fillStyle: 'solid' }),
  ...(strokeColor && { strokeColor }),
  ...(strokeStyle && { strokeStyle }),
  ...(link && { link }),
});
const labelOf = ({ label, fontSize, strokeColor }) => (label ? { label: { text: label, fontSize: fontSize ?? 20, ...(strokeColor && { strokeColor }) } } : {});
const convert = (skeletons, regenerateIds = false) => convertToExcalidrawElements(skeletons, { regenerateIds });

// What Excalidraw makes a box or a text from.
function skeletonOf(s) {
  const at = { type: s.type ?? 'rectangle', ...(s.id && { id: s.id }), x: s.x ?? 0, y: s.y ?? 0, ...styleOf(s) };
  if (kindOf(s) === 'text') return { ...at, text: s.text, fontSize: s.fontSize ?? 20 };
  return { ...at, width: s.width ?? BOX.width, height: s.height ?? BOX.height, ...labelOf(s) };
}

async function fromShapes(shapes, old) {
  const errors = shapeErrors(shapes, old);
  if (errors.length) throw new Error(errors.join('\n'));
  await loadFonts(shapes.map((s) => s.label ?? s.text ?? '').join(''));

  const oldBoxes = old.filter((e) => BOX_TYPES.has(e.type));
  const sized = shapes.filter((s) => kindOf(s) !== 'arrow').map((s) => {
    const [{ type, width, height }] = convert([skeletonOf(s)]);
    return { ...s, type, width, height };
  });
  const placed = placeOnGrid(sized, originBeside(old));
  const boxes = new Map([...oldBoxes, ...placed].map((b) => [b.id, b]));
  const arrows = shapes.filter((s) => s.type === 'arrow');
  const sides = sidesOf(arrows);
  const used = new Set(arrows.flatMap((a) => [a.from, a.to]));
  // An arrow can only be bound to a box in the same list, so the boxes of the drawing stand in for themselves.
  const standIns = oldBoxes.filter((b) => used.has(b.id)).map(({ type, id, x, y, width, height }) => ({ type, id, x, y, width, height }));

  const made = convert([
    ...standIns,
    ...placed.map(skeletonOf),
    ...arrows.map((a) => ({
      type: 'arrow',
      ...(a.id && { id: a.id }),
      ...arrowBetween(boxes.get(a.from), boxes.get(a.to), sides.get(a)),
      ...styleOf(a),
      ...labelOf(a),
      start: { id: a.from },
      end: { id: a.to },
    })),
  ]);
  const isStandIn = new Set(standIns.map((s) => s.id));
  const links = Object.fromEntries(
    made.filter((e) => isStandIn.has(e.id)).map((e) => [e.id, (e.boundElements ?? []).map((b) => b.id)]),
  );
  return { elements: made.filter((e) => !isStandIn.has(e.id)), links };
}

async function fromMermaid(text, old) {
  const [{ parseMermaidToExcalidraw }] = await Promise.all([mermaidToExcalidraw(), loadFonts(text)]);
  let parsed;
  try {
    parsed = await parseMermaidToExcalidraw(text, { themeVariables: { fontSize: '20px' } });
  } catch (e) {
    throw new Error(`Mermaid: ${e.message}`);
  }
  const known = new Set(old.map((e) => e.id));
  const ids = parsed.elements.map((e) => e.id).filter(Boolean);
  const isTaken = ids.some((id) => known.has(id)) || new Set(ids).size < ids.length;
  const made = convert(parsed.elements, isTaken);
  const bounds = boundsOf(made);
  if (!bounds) throw new Error('Mermaid made no shapes');
  const to = originBeside(old);
  const batch = crypto.randomUUID().slice(0, 8);
  const elements = made.map((e) => ({
    ...e,
    x: e.x - bounds.left + to.x,
    y: e.y - bounds.top + to.y,
    groupIds: (e.groupIds ?? []).map((g) => `${g}-${batch}`),
  }));
  return { elements, files: parsed.files };
}

// The new shapes for a drawing with the shapes `old`: {elements, files, links}. The server writes them to the file.
export const draw = ({ mermaid, shapes }, old) => (mermaid === undefined ? fromShapes(shapes, old) : fromMermaid(String(mermaid), old));
