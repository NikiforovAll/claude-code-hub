// The page can only push to the session, so what it changes in the board's record goes through this server.
import { MAX_IDS, removalOf } from './app/threads.mjs';
import { fail } from './vaults.mjs';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_DELETED = 1000;
const TRIES = 3;

export function createRelay({ board, port }) {
  // The answer of the board, or null when the record changed after it was read or a push is on its way to the session.
  async function ask(route, body) {
    const res = await fetch(board + route, {
      signal: AbortSignal.timeout(5000),
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    }).catch(() => null);
    if (body && res?.status === 409) return null;
    if (!res?.ok) throw fail(502, 'board');
    return res.json();
  }

  // Entries that start this server the same way share it, so `addedAt` tells whose record it is.
  async function recordOf(session, addedAt) {
    const lists = await ask(`/api/addons?session=${session}`);
    const mine = [...lists.session, ...(lists.project ?? []), ...lists.global].filter((a) => a.relay && URL.parse(a.url)?.port === String(port));
    for (const { id } of mine) {
      const route = `/api/addons/${encodeURIComponent(id)}/relay/${session}`;
      const { record } = await ask(route);
      if (record.addedAt === addedAt) return { route, record };
    }
    throw fail(404, 'record');
  }

  // `edit(lists, record)` changes the lists of ids in the data, and gives what else goes in the update.
  let last = Promise.resolve();
  async function change({ session, addedAt, ids }, edit, min = 1) {
    if (!board) throw fail(502, 'board');
    if (!UUID.test(session ?? '')) throw fail(400, 'session');
    if (!Array.isArray(ids) || ids.length < min || ids.length > MAX_IDS || !ids.every((id) => typeof id === 'string' && id && id.length <= 64)) throw fail(400, 'comments');
    const done = last.then(async () => {
      for (let i = 0; i < TRIES; i++) {
        const { route, record } = await recordOf(session, addedAt);
        const lists = Object.fromEntries(['resolved', 'deleted', 'drafts'].map((name) => [name, new Set(record.data?.[name])]));
        const more = edit(lists, record);
        const data = { resolved: [...lists.resolved], deleted: [...lists.deleted].slice(-MAX_DELETED), drafts: [...lists.drafts] };
        if (await ask(route, { rev: record.rev, data, ...more })) return data;
      }
      throw fail(502, 'board');
    });
    last = done.catch(() => {});
    return done;
  }

  // Each gives the new `data` of the record.
  return {
    async resolve({ resolved, ...asked }) {
      if (typeof resolved !== 'boolean') throw fail(400, 'resolved');
      return change(asked, (lists) => {
        for (const id of asked.ids) resolved ? lists.resolved.add(id) : lists.resolved.delete(id);
      });
    },
    // Deletes resolved comments for good. Their ids stay, because the agent can still send a result for one.
    async remove(asked) {
      return change(asked, (lists, record) => {
        for (const id of asked.ids) {
          if (!lists.resolved.delete(id)) throw fail(409, 'resolved');
          lists.deleted.add(id);
        }
        return { remove: removalOf(record, lists.deleted) };
      });
    },
    // The comments with unsent text. The text stays in the browser.
    async drafts(asked) {
      return change(asked, (lists) => {
        lists.drafts = new Set(asked.ids);
      }, 0);
    },
  };
}
