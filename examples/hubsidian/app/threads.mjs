import { vaultId } from './vault-path.mjs';

// The comments of a session, from the relay record: what the user sent, and what the agent answered to each.
// `vault` is the one that was open when the user sent the comment.
export function threadsOf({ pushes, requests, data }) {
  const threads = new Map();
  const add = (id, entry) => {
    if (!threads.has(id)) threads.set(id, { id, entries: [] });
    threads.get(id).entries.push(entry);
    return threads.get(id);
  };
  for (const push of pushes) {
    const vault = push.items.find((i) => i.action === 'vault')?.data.path;
    for (const { action, data } of push.items) {
      if (action === 'comment') Object.assign(add(data.id, { by: 'user', text: data.comment }), { note: data.note, heading: data.heading, quote: data.quote, line: data.line, vault });
    }
  }
  for (const [request, { input, state, data, response }] of Object.entries(requests)) {
    if (input !== 'result' || state === 'withdrawn') continue;
    const thread = add(data.comment, { by: 'agent', state: data.state, text: data.text ?? '' });
    Object.assign(thread, { state: data.state, request: state === 'open' ? request : null });
    if (response) {
      thread.entries.push({ by: 'user', text: response.data.text });
      thread.state = 'sent';
    }
  }
  const waiting = new Set(pushes.filter((p) => !p.delivered).flatMap(commentsIn));
  const resolved = new Set(data?.resolved);
  // The agent can send a result for a comment after the user deleted it.
  for (const id of data?.deleted ?? []) threads.delete(id);
  for (const thread of threads.values()) {
    thread.state ??= 'sent';
    if (thread.state === 'sent' && waiting.has(thread.id)) thread.state = 'waiting';
    thread.resolved = resolved.has(thread.id);
  }
  return [...threads.values()];
}

// The agent's last word is a reply that the user has not sent an answer to.
export const isToAnswer = (t) => !t.resolved && t.state === 'reply';

// The most ids in one change of the record.
export const MAX_IDS = 1000;

// How many comments need the user: the replies to answer, and those with unsent text. `data.drafts` has the ids of the
// last, also of a comment that the text answers, so nothing counts twice. One that was just sent can still be in it.
export function waitingIn(record) {
  const ids = new Set(record.data?.drafts);
  for (const id of record.data?.deleted ?? []) ids.delete(id);
  for (const t of threadsOf(record)) {
    if (isToAnswer(t)) ids.add(t.id);
    else if (t.resolved || t.state !== 'done') ids.delete(t.id);
  }
  return ids.size;
}

// The ids of the comments that a push sends or answers.
export const commentsIn = ({ items }) => items.flatMap(({ action, data }) => (action === 'comment' ? data.id : action === 'answer' ? data.comment : []));

// What a delete of the comments `ids` takes out of the record: the comments, and the results with the answers to them.
// A push that has no comment or answer left has only its vault, which goes too.
export function removalOf({ requests, pushes }, ids) {
  const goes = (list) => commentsIn({ items: list }).every((id) => ids.has(id));
  return {
    requests: Object.keys(requests).filter((id) => ids.has(requests[id].data?.comment)),
    items: pushes.flatMap(({ id: push, items }) => {
      const isEmpty = goes(items);
      return items.flatMap((i, item) => (i.request === undefined && (isEmpty || (i.action === 'comment' && goes([i]))) ? { push, item } : []));
    }),
  };
}

// The comments of the open vault, and those of other vaults. One without a vault shows everywhere.
export function splitByVault(threads, vault) {
  const open = vaultId(vault);
  const isHere = (t) => !t.vault || vaultId(t.vault) === open;
  return { here: threads.filter(isHere), elsewhere: threads.filter((t) => !isHere(t)) };
}
