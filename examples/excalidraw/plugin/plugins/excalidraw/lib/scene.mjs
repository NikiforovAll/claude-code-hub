// The name and the text of a drawing file. The add-on's server, its page and the script share it.
export const EXT = '.excalidraw';
export const isDrawing = (name) => name.toLowerCase().endsWith(EXT);

const write = (scene) => `${JSON.stringify(scene, null, 2)}\n`;
const EMPTY = { type: 'excalidraw', version: 2, source: 'claude-code-hub', elements: [], appState: { viewBackgroundColor: '#ffffff' }, files: {} };

export const emptyDrawing = () => write(EMPTY);

export function parseDrawing(text) {
  let scene;
  try {
    scene = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new Error(`The file is not valid JSON: ${e.message}`);
  }
  if (!scene || typeof scene !== 'object' || !Array.isArray(scene.elements)) throw new Error('The file is not a drawing: it has no list `elements`');
  return scene;
}

export const shapesOf = (scene) => scene.elements.filter((e) => e && typeof e === 'object' && !e.isDeleted);

// Adds shapes to a drawing. `links` are the new arrows of shapes that are already there: {<shape id>: [<arrow id>]}.
export function addTo(text, { elements, files = {}, links = {} }, { replace = false } = {}) {
  const scene = text === undefined ? EMPTY : parseDrawing(text);
  const old = replace ? [] : scene.elements;
  const ids = new Set(old.map((e) => e?.id));
  const twice = elements.filter((e) => ids.has(e.id)).map((e) => e.id);
  if (twice.length) throw new Error(`The drawing already has shapes with these ids: ${twice.join(', ')}. Use other ids, or --replace`);
  const gone = Object.keys(links).filter((id) => !ids.has(id));
  if (gone.length) throw new Error(`These shapes are no longer in the drawing: ${gone.join(', ')}`);
  const linked = old.map((e) => {
    const more = links[e?.id];
    return more ? { ...e, boundElements: [...(e.boundElements ?? []), ...more.map((id) => ({ id, type: 'arrow' }))] } : e;
  });
  return write({ ...scene, elements: [...linked, ...elements], files: { ...(replace ? {} : scene.files), ...files } });
}
