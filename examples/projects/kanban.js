(() => {
  const mod = window.ClaudeHub?.mod;
  if (!mod) return;

  // The plugin links the first page of the project's vault to the lead's session, and that link marks a lead.
  const FIRST_PAGE = /^(.+[\\/]knowledge)[\\/]project\.md$/i;
  const vaultOf = (links) => links.map((p) => p.match(FIRST_PAGE)?.[1]).find(Boolean);
  const CROWN =
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round" width="12" height="12"><path d="M3 7l4.5 4L12 4l4.5 7L21 7l-2 12H5z"/></svg>';
  const REFRESH_MS = 15_000;
  let vaults = new Map();
  let checkedAt = 0;

  const isOpen = (id) => document.querySelector(`[data-hub-part="session-card"][data-session-id="${CSS.escape(id)}"]`)?.classList.contains('active');

  // Kanban shows a pane only of the session on screen, and a click on a card switches after a fetch.
  async function openSession(card) {
    const id = card.dataset.sessionId;
    if (isOpen(id)) return;
    card.click();
    for (let i = 0; i < 100 && !isOpen(id); i++) await new Promise((r) => setTimeout(r, 50));
  }

  // The mod surface does not list these functions of Kanban's page.
  const { copyText, paneRequest, showToast, terminalFetch } = window;

  async function request(method, url, body) {
    const data = await paneRequest(method, url, body);
    if (data.error) throw new Error(data.error);
    return data;
  }

  function tellToInstall(id, vault) {
    const command = `claude-code-hub ext install hubsidian --scope session --session ${id} --set "vault=${vault}"`;
    const copy = { label: 'Copy command', onClick: () => copyText(command, 'command') };
    showToast('This session has no Hubsidian to show the vault', 'info', copy, 'Run the install command in a terminal, then click the crown again.');
  }

  async function openVault(card) {
    const id = card.dataset.sessionId;
    const vault = vaults.get(id);
    await openSession(card);
    const session = encodeURIComponent(id);
    const list = await request('GET', `/api/addons?session=${session}`);
    const addon = [...list.session, ...list.project, ...list.global].find((a) => a.key === 'hubsidian');
    if (!addon) return tellToInstall(id, vault);
    await request('PUT', `/api/addons/${addon.id}/settings`, { session: id, scope: 'session', values: { vault } });
    if (addon.place === 'pane') return request('POST', `/api/panes/${session}/${addon.id}/show`, {});
    const shown = await terminalFetch(`/api/sessions/${session}/dock`, 'POST', { item: 'addon', action: 'show', id: addon.id });
    const { status, error } = await shown.json();
    if (!shown.ok) throw new Error(error);
    if (status !== 'shown') showToast('In Quake style the rail shows with the terminal. Open the terminal to see Hubsidian.', 'info');
  }

  function makeCrown(card) {
    const crown = Object.assign(document.createElement('span'), { className: 'projects-crown', title: 'Open the project vault', innerHTML: CROWN });
    crown.onclick = (e) => {
      e.stopPropagation();
      openVault(card).catch((err) => showToast(`Could not open the vault: ${err.message}`, 'error'));
    };
    return crown;
  }

  function paint() {
    for (const card of document.querySelectorAll('[data-hub-part="session-card"]')) {
      const lead = vaults.has(card.dataset.sessionId);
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
    vaults = new Map(Object.entries(links).map(([id, l]) => [id, vaultOf(l)]).filter(([, vault]) => vault));
    paint();
  }

  mod.on('sessions.rendered', () => {
    paint();
    if (!document.hidden && Date.now() - checkedAt > REFRESH_MS) refresh().catch(() => {});
  });
})();
