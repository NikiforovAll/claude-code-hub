// The state of each call, worked out from the relay record. The page and the server both load this file.
(function (root) {
  const eventsOf = (record, id) => Object.entries(record.requests).filter(([, r]) => r.input !== 'call' && r.state !== 'withdrawn' && r.data.call === id);

  function callOf(record, sent, id, request) {
    const options = [...request.data.options];
    const indexOf = (name) => {
      const at = options.findIndex((o) => o.name === name);
      return at >= 0 ? at : options.push({ name, cost: '' }) - 1;
    };
    const mine = sent.filter((i) => i.data.call === id);
    let on = id;
    let choice = 0;
    let state = 'new';
    let why = '';
    let note = '';
    for (const [eventId, { input, data }] of eventsOf(record, id)) {
      if (data.option !== undefined) choice = indexOf(data.option);
      state = input === 'made' ? 'settled' : 'changed';
      why = input === 'changed' ? data.why : '';
      note = data.note ?? '';
      on = eventId;
    }
    const mark = record.data?.marks?.[id];
    if (mark?.on === on) state = mark.state === 'kept' ? 'settled' : mark.state;
    const asked = mine.findLast((i) => i.action === 'change' && i.data.on === on)?.data.to;
    return {
      ...request.data,
      id,
      on,
      options,
      choice,
      state,
      kept: state === 'settled' && mark?.on === on,
      yours: mine.some((i) => i.action === 'change' && i.data.to === options[choice].name),
      note,
      reason: why,
      sentChange: asked === undefined ? null : indexOf(asked),
      sentKept: sent.some((i) => i.action === 'keep' && i.data.calls.some((x) => x.call === id && x.on === on)),
      sentQuestions: mine.filter((i) => i.action === 'discuss' && i.data.on === on).map((i) => i.data.text),
    };
  }

  // In the order the agent logged them, with the settled ones at the end. A cleared call comes back when it changes.
  function callsOf(record) {
    const sent = record.pushes.flatMap((p) => p.items);
    const calls = Object.entries(record.requests)
      .filter(([, r]) => r.input === 'call' && r.state !== 'withdrawn')
      .map(([id, r]) => callOf(record, sent, id, r))
      .filter((c) => c.state !== 'cleared');
    return [...calls.filter((c) => c.state !== 'settled'), ...calls.filter((c) => c.state === 'settled')];
  }

  // The marks with the new ones in. One made on an older request of its call is left out: the user did not see the latest.
  function withMarks(record, marks) {
    const latest = new Map(callsOf(record).map((c) => [c.id, c.on]));
    const fresh = Object.entries(marks).filter(([id, m]) => latest.get(id) === m?.on);
    return { ...record.data?.marks, ...Object.fromEntries(fresh.map(([id, { state, on }]) => [id, { state, on }])) };
  }

  // A call that waits for the user: not settled, and nothing sent on its latest request.
  const isUnsettled = (c) => c.state !== 'settled' && c.sentChange === null && !c.sentKept && !c.sentQuestions.length;
  const unsettledIn = (record) => callsOf(record).filter(isUnsettled).length;

  const api = { callsOf, withMarks, isUnsettled, unsettledIn };
  if (typeof module === 'object') module.exports = api;
  else root.Calls = api;
})(globalThis);
