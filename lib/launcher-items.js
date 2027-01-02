const ITEM_OPS = ['restart', 'remove'];
const MAX_PARAM = 500;

// `open` names one of the app's own actions for Enter on the row; the page checks the app handles it.
function cleanOpen(open) {
  if (!open || typeof open.action !== 'string' || !open.action) return null;
  const raw = open.params && typeof open.params === 'object' && !Array.isArray(open.params) ? open.params : {};
  const params = Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string' && v.length <= MAX_PARAM));
  return { action: open.action, params };
}

function cleanLauncherItems(items) {
  if (!Array.isArray(items)) return null;
  return items
    .filter((i) => typeof i?.id === 'string' && typeof i.name === 'string')
    .map((i) => {
      const open = cleanOpen(i.open);
      return {
        id: i.id,
        name: i.name,
        kind: typeof i.kind === 'string' ? i.kind : '',
        detail: typeof i.detail === 'string' ? i.detail : '',
        state: typeof i.state === 'string' ? i.state : '',
        path: typeof i.path === 'string' ? i.path : '',
        ops: Array.isArray(i.ops) ? i.ops.filter((op) => ITEM_OPS.includes(op)) : [],
        ...(open && { open }),
      };
    });
}

// What the terminal app can open as a tab. `label` is the title of the group, `badge` a word on each row.
function cleanBlocks(list) {
  const text = (v) => (typeof v === 'string' ? v : '');
  const types = Array.isArray(list?.types) ? list.types : [];
  return {
    label: text(list?.label),
    badge: text(list?.badge),
    types: types.filter((b) => text(b?.type) && text(b.title)).map(({ type, title }) => ({ type, title })),
  };
}

module.exports = { ITEM_OPS, cleanLauncherItems, cleanBlocks };
