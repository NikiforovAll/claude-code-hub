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

module.exports = { ITEM_OPS, cleanLauncherItems };
