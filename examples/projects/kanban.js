(() => {
  const mod = window.ClaudeHub?.mod;
  if (!mod) return;

  // The plugin links a pad and its project.md to the lead's session, so the two links together mark a lead.
  const NOTES = /[\\/]project\.md$/i;
  const padOf = (links) => links.filter((p) => NOTES.test(p)).map((p) => p.replace(NOTES, (m) => `${m[0]}scratchpad.json`)).find((p) => links.includes(p));
  const CROWN =
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round" width="12" height="12"><path d="M3 7l4.5 4L12 4l4.5 7L21 7l-2 12H5z"/></svg>';
  const REFRESH_MS = 15_000;
  let pads = new Map();
  let checkedAt = 0;

  const isOpen = (id) => document.querySelector(`[data-hub-part="session-card"][data-session-id="${CSS.escape(id)}"]`)?.classList.contains('active');

  // Kanban shows a pane only of the session on screen, and a click on a card switches after a fetch.
  async function openSession(card) {
    const id = card.dataset.sessionId;
    if (isOpen(id)) return;
    card.click();
    for (let i = 0; i < 100 && !isOpen(id); i++) await new Promise((r) => setTimeout(r, 50));
  }

  async function openPad(card) {
    const id = card.dataset.sessionId;
    await openSession(card);
    const target = pads.get(id);
    // The pad's folder is always `knowledge`, so the folder above it names the pane.
    const title = target.split(/[\\/]/).at(-3);
    const panes = `/api/panes/${encodeURIComponent(id)}`;
    const r = await fetch(panes, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'scratchpad', target, title }) });
    const { pane, error } = await r.json();
    if (!pane) throw new Error(error);
    await fetch(`${panes}/${pane.id}/show`, { method: 'POST' });
  }

  function makeCrown(card) {
    const crown = Object.assign(document.createElement('span'), { className: 'projects-crown', title: 'Open the project scratchpad', innerHTML: CROWN });
    crown.onclick = (e) => {
      e.stopPropagation();
      openPad(card).catch((err) => (crown.title = `Could not open the scratchpad: ${err.message}`));
    };
    return crown;
  }

  function paint() {
    for (const card of document.querySelectorAll('[data-hub-part="session-card"]')) {
      const lead = pads.has(card.dataset.sessionId);
      // The mod surface does not list the name. Without it, a long name runs under the crown.
      card.querySelector('.session-name')?.classList.toggle('projects-name', lead);
      const crown = card.querySelector('.projects-crown');
      if (!lead) crown?.remove();
      else if (!crown) card.prepend(makeCrown(card));
    }
  }

  async function refresh() {
    checkedAt = Date.now();
    const r = await fetch('/api/document/links');
    if (!r.ok) return;
    const links = await r.json();
    pads = new Map(Object.entries(links).map(([id, l]) => [id, padOf(l)]).filter(([, pad]) => pad));
    paint();
  }

  mod.on('sessions.rendered', () => {
    paint();
    if (!document.hidden && Date.now() - checkedAt > REFRESH_MS) refresh().catch(() => {});
  });
})();
