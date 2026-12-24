const list = document.getElementById('projects');
const message = document.getElementById('message');

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

function card(p) {
  const head = el('header', {}, el('h2', { textContent: p.name }));
  if (hub.can('scratchpad.open')) {
    head.append(el('button', { textContent: 'Open scratchpad', onclick: () => open('scratchpad.open', { path: p.pad, project: p.pad.split(/[\\/]/).slice(0, -2).join('/'), session: p.lead ?? '' }) }));
  }
  if (p.lead && hub.can('session.open')) {
    head.append(el('button', { textContent: 'Open lead', onclick: () => open('session.open', { session: p.lead }) }));
  }
  const when = p.notesAt ? `Notes changed ${new Date(p.notesAt).toLocaleString()}` : 'The notes file is missing';
  const lead = p.lead ? `Lead ${p.lead.slice(0, 8)}` : 'No lead';
  return el(
    'article',
    {},
    head,
    el('div', { className: 'meta', textContent: `${lead} · ${when}` }),
    el('div', { className: 'meta', textContent: p.pad }),
    ...(p.notes ? [el('pre', { textContent: p.notes })] : []),
  );
}

let projects = [];
const draw = () => list.replaceChildren(...projects.map(card));

async function load() {
  try {
    const r = await fetch('/api/projects');
    const body = await r.json();
    if (!r.ok) throw new Error(body.error);
    projects = body.projects;
    draw();
    message.textContent = projects.length ? '' : 'No projects yet. Type /hub-projects:promote-to-project <name> in a session to make it a project lead.';
  } catch (e) {
    message.textContent = `Could not read the projects: ${e.message}`;
  }
}

async function open(action, params) {
  const r = await hub.invoke(action, params);
  if (!r.ok) message.textContent = `The hub could not open it: ${r.reason}`;
}

// #region HUB_INTEGRATION
const hub = ClaudeHub.connect();
hub.bindTheme({
  get: () => ({ theme: document.body.classList.contains('light') ? 'light' : 'dark', colorTheme: document.body.dataset.colorTheme || 'ember' }),
  set: ({ theme, colorTheme }) => {
    document.body.className = theme;
    document.body.dataset.colorTheme = colorTheme;
  },
});
hub.onActive((active) => active && load());
hub.onStatus(draw);
// #endregion HUB_INTEGRATION

load();
