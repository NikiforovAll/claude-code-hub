// The drawings of each session: {rev, drawings: [{path, isNew}], open}. A higher `rev` is newer. The board keeps them in the session's record of this add-on.
// The page can only push to the session, so its changes come through this server.
import { fail, inTurn } from './files.mjs';

const MAX_DRAWINGS = 200;
const TRIES = 3;

const clean = ({ rev = 0, data } = {}) => ({
  rev,
  drawings: (data?.drawings ?? []).map(({ path, isNew }) => ({ path, ...(isNew && { isNew }) })),
  open: data?.open ?? null,
});

// The open drawing is always on the list, also when the list is cut.
function tidy({ drawings, open }) {
  const row = drawings.find((d) => d.path === open);
  const kept = drawings.slice(0, MAX_DRAWINGS);
  if (row && !kept.includes(row)) kept[MAX_DRAWINGS - 1] = row;
  return { drawings: kept, open: row?.path ?? null };
}

export function createCollections({ board, port }) {
  // Without a board or a session, such as the page in a browser tab, they last as long as this server.
  const own = new Map();

  // Null when the record changed after it was read.
  async function ask(route, body) {
    const res = await fetch(board + route, {
      signal: AbortSignal.timeout(5000),
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    }).catch(() => null);
    if (body && res?.status === 409) return null;
    if (!res?.ok) throw fail(502, 'board');
    return res.json();
  }

  async function recordOf(session) {
    const lists = await ask(`/api/addons?session=${session}`);
    const mine = [lists.session, lists.project, lists.global].flatMap((list) => list ?? []).find((a) => a.relay && URL.parse(a.url)?.port === String(port));
    if (!mine) throw fail(502, 'board');
    const route = `/api/addons/${encodeURIComponent(mine.id)}/relay/${session}`;
    return { route, record: (await ask(route)).record };
  }

  const isLocal = ({ session }) => !board || !session;

  async function read(place) {
    return clean(isLocal(place) ? own.get(place.room) : (await recordOf(place.session)).record);
  }

  async function write(place, edit) {
    for (let n = 0; n < TRIES; n++) {
      const { route, record } = isLocal(place) ? { record: own.get(place.room) } : await recordOf(place.session);
      const next = clean(record);
      edit(next);
      const data = tidy(next);
      if (!route) own.set(place.room, { rev: next.rev + 1, data });
      const saved = route ? await ask(route, { rev: next.rev, data }) : own.get(place.room);
      if (saved) return clean({ rev: saved.rev, data });
    }
    throw fail(502, 'board');
  }

  return {
    read,
    // `edit` changes the collection in place.
    change: (place, edit) => inTurn(`list ${place.room}`, () => write(place, edit)),
  };
}
