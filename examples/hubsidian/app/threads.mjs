// The comments of a session, from the relay record: what the user sent, and what the agent answered to each.
export function threadsOf({ pushes, requests }) {
  const threads = new Map();
  const add = (id, entry) => {
    if (!threads.has(id)) threads.set(id, { id, entries: [] });
    threads.get(id).entries.push(entry);
    return threads.get(id);
  };
  for (const push of pushes) {
    for (const { action, data } of push.items) {
      if (action === 'comment') Object.assign(add(data.id, { by: 'user', text: data.comment }), { note: data.note, heading: data.heading, quote: data.quote, line: data.line });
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
  for (const thread of threads.values()) thread.state ??= 'sent';
  return [...threads.values()];
}
