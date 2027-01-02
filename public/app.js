let apps = {};
// bindings() builds it from apps and userKeys; setApps clears it.
let keymap = null;
// config.json `keys`, {actionId: combo | null}, from /api/config.
let userKeys = {};
const { comboOf, codeOf, keyParts } = ClaudeHubKeys;
let activeApp = null;
// The app launcher's cursor starts here, so Ctrl+Alt+A then Enter goes back to the last tab.
let previousApp = null;
const iframes = {};
const loadedApps = new Set();
const guardedApps = new Set();
let closeAllowed = false;
// App id → the topics its hub:hello subscribes to. An app is live from its hello until the next
// iframe load: e.source is the same WindowProxy across reloads, so a new document starts unknown.
const liveApps = new Map();
// Window → {appId, topics}: an app's page framed inside another app's page, such as a cck pane
// (protocol §5.1). A pane does not reload when its parent does, so a closed window is dropped on send.
const nestedApps = new Map();
// Apps whose next document the hub loads from an action URL.
const linkLoads = new Set();
const HUB_PROTOCOLS = [1];
// Option+digit types a character on macOS (Option+5 is '[' on German layouts), so the tab numbers
// there are Control+Option+digit.
const IS_MAC = /^Mac/i.test(navigator.userAgentData?.platform || navigator.platform || '');
// {theme: 'dark'|'light', colorTheme: '<id>', colorThemes: {<configDir>: '<id>'}} — survives hub
// reloads so late-loading iframes and fresh sessions get the last chosen theme. Light/dark is
// global; the color theme is per config dir, and colorTheme is the last one picked anywhere, which
// a dir that has never been themed inherits.
const themeState = loadThemeState();
// Keys themeState.colorThemes. Null in a new tab until /api/config lands, so the first paint uses
// the fallback. Each tab keeps its own dir and its previous one in sessionStorage, so a reload and a
// hub restart bring it back on the same dir.
let activeConfigDir = sessionValue('hub-config-dir');
let windowPrevious = sessionValue('hub-previous-config-dir');
// {project, encoded, name} — the current project scope. Deliberately NOT persisted, unlike
// hub-theme: starting unset means there is nothing to race against each sub-app's own
// project self-restore on boot. Once set it never returns to null.
let projectState = null;
// Topic → {from, payload}: the last value of each topic an app published. Cleared with projectState.
const published = new Map();
// App id → the published topics it missed while hidden. It gets their last value when it comes on screen.
const missed = new Map();
const MAX_EVENT_CHARS = 16 * 1024;
// The config dir the hub falls back to (~/.claude). Stays out of the window title.
let defaultConfigDir = null;
// What Ctrl+Alt+W does: 'palette' opens the config-dir palette, 'swap' switches to the previous dir.
let configDirSwitch = 'palette';
let animations = 'system';
let modSettings = {};
// config.json voice.enabled; hub.voice has no default key without it.
let voiceOn = false;
// 'hex' or 'browser', the Speech to text setting.
let voiceProvider = null;
let voiceHex = false;
// The grammar's commands, {action, label, param, say, help}, for the voice help panel.
let voiceCommands = [];
const voiceInBrowser = () => voiceProvider === 'browser';
// The app launcher's footer: the hub version from /api/config and its plugin from /api/apps/stats.
const hubInfo = { version: null, plugin: null };
// mode: 'project' (Ctrl+Alt+P), 'configDir' (Ctrl+Alt+W) or 'app' (Ctrl+Alt+A). One widget, three row sources.
const palette = {
  open: false,
  mode: 'project',
  projects: [],
  configDirs: { dirs: [], active: null, previous: null },
  rows: [],
  sel: 0,
  query: '',
  confirmOp: null,
  message: null,
};

function sessionValue(key) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function rememberWindowDir() {
  try {
    if (activeConfigDir) sessionStorage.setItem('hub-config-dir', activeConfigDir);
    if (windowPrevious) sessionStorage.setItem('hub-previous-config-dir', windowPrevious);
    else sessionStorage.removeItem('hub-previous-config-dir');
  } catch {}
}

function loadThemeState() {
  let state;
  try {
    state = JSON.parse(localStorage.getItem('hub-theme')) ?? {};
  } catch {
    state = {};
  }
  if (!state.colorThemes || typeof state.colorThemes !== 'object') state.colorThemes = {};
  return state;
}

// The color theme of the active config dir, falling back to the last one picked anywhere.
// An id the registry lacks shows as Ember everywhere, so the hub page and every app agree.
const DEFAULT_COLOR_THEME = 'ember';

// The theme under the theme picker's cursor: shown in every app but not saved. Null outside the picker.
let previewTheme = null;

function savedColorTheme() {
  const id = themeState.colorThemes[activeConfigDir] ?? themeState.colorTheme;
  return id && hubThemes.length && !themeVars[id] ? DEFAULT_COLOR_THEME : id;
}

function activeColorTheme() {
  return previewTheme ?? savedColorTheme();
}

// The theme every app shows when none was ever picked.
function shownColorTheme() {
  return savedColorTheme() ?? DEFAULT_COLOR_THEME;
}

function osTheme() {
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

// Sub-apps disagree on their first-run default (marketplace follows the OS, the rest start dark),
// so an unset theme resolves to the OS preference here and reaches every iframe on load.
function themePayload() {
  return { theme: themeState.theme ?? osTheme(), colorTheme: activeColorTheme() };
}

function themeEvent() {
  const payload = themePayload();
  const vars = themeVars[payload.colorTheme ?? DEFAULT_COLOR_THEME]?.[payload.theme];
  return vars ? { ...payload, vars } : payload;
}

function sendTheme(appId) {
  sendTopic(appId, 'theme.changed', themeEvent());
}

// {<themeId>: {dark, light}}, each a map of the apps' core CSS variables, from /api/config, which
// derives it from lib/themes.json — the same registry that generates each sub-app's themes.css.
// Empty until config arrives, and empty if the registry is unreadable; then the hub keeps
// index.html's colors.
let themeVars = {};
// The picker list that welcome carries.
let hubThemes = [];
// {<action>: {app, params, url, mode}} from the manifests, one handler each, from /api/config.
let actions = {};
// The hub page's names for the core variables. --bg is the apps' --bg-deep, so the loading screen
// hands off to an iframe without a flash of another color.
const HUB_VARS = {
  '--accent': '--accent',
  '--bg': '--bg-deep',
  '--surface': '--bg-surface',
  '--surface-hover': '--bg-hover',
  '--border': '--border',
  '--text': '--text-primary',
  '--text-dim': '--text-muted',
};
// The last applied variables, so the loading screen paints in the theme before /api/config lands.
const PALETTE_KEY = 'hub-palette';
// /?nomods: the safe mode for a mod that breaks a page. The hub page and every app frame load no mod.
const NO_MODS = new URLSearchParams(location.search).has('nomods');
if (NO_MODS) document.querySelector('link[href="/mods/hub.css"]')?.remove();

// Paints the hub's own surfaces (loading screen, palette) in the active theme. The hub relays
// hub:theme to the sub-apps; this is what makes it apply to the hub's own chrome too.
function applyHubTheme() {
  const mode = themeState.theme ?? osTheme();
  const root = document.documentElement;
  root.classList.toggle('light', mode === 'light');
  root.dataset.hubMode = mode;
  // No app has named a theme yet: paint the one every app starts with.
  const theme = activeColorTheme() ?? DEFAULT_COLOR_THEME;
  const key = `${theme}/${mode}`;
  const core = themeVars[theme]?.[mode];
  let vars = core && Object.fromEntries(Object.entries(HUB_VARS).map(([hub, name]) => [hub, core[name]]));
  try {
    if (!vars) {
      const cached = JSON.parse(localStorage.getItem(PALETTE_KEY));
      if (cached?.key === key) vars = cached.vars;
    } else if (previewTheme === null) localStorage.setItem(PALETTE_KEY, JSON.stringify({ key, vars }));
  } catch {}
  root.style.cssText = '';
  for (const [name, value] of Object.entries(vars ?? {})) root.style.setProperty(name, value);
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(root).getPropertyValue('--bg').trim();
}

// Claude's on-disk project-directory name: every non-alphanumeric character becomes a dash. The hub
// owns this transform so cost never has to convert anything; the inverse is lossy and not needed.
function encodeProjectPath(p) {
  return p.replace(/[^a-zA-Z0-9]/g, '-');
}

function basename(p) {
  return p.split(/[/\\]/).filter(Boolean).pop() || p;
}

function dirName(p) {
  if (p === defaultConfigDir) return 'main';
  const base = basename(p);
  return base.replace(/^\.claude-/, '').replace(/^\./, '') || base;
}

function parentOf(p) {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i <= 0 ? '' : p.slice(0, i);
}

function originOf(appId) {
  return new URL(apps[appId].url).origin;
}

function postTo(appId, message) {
  // Before the iframe commits its src its contentWindow is still on the hub's own
  // origin, so a send addressed to the sub-app origin is refused and logged. The
  // app's hello brings the current state anyway, so skipping here loses nothing.
  if (!loadedApps.has(appId)) return;
  iframes[appId]?.contentWindow?.postMessage(message, originOf(appId));
}

function appIdOf(source) {
  return Object.keys(iframes).find((id) => iframes[id].contentWindow === source);
}

function appIdByOrigin(origin) {
  return Object.keys(apps).find((id) => originOf(id) === origin);
}

// A frame below a tab's frame. A cross-origin WindowProxy still exposes parent, and a popup or
// another top window never reaches a tab.
function underTab(source) {
  for (let w = source?.parent; w && w !== window; w = w.parent) {
    if (appIdOf(w)) return true;
    if (w === w.parent) return false;
  }
  return false;
}

function postNested(win, message) {
  const nested = nestedApps.get(win);
  if (!nested) return;
  if (win.closed) {
    nestedApps.delete(win);
    return;
  }
  win.postMessage(message, originOf(nested.appId));
}

function sendNestedTheme(win, payload = themeEvent()) {
  if (nestedApps.get(win)?.topics.has('theme.changed')) {
    postNested(win, { type: 'hub:event', topic: 'theme.changed', payload });
  }
}

// The last value lives in themeState and projectState, so a replay after welcome is a send.
function sendTopic(appId, topic, payload) {
  if (liveApps.get(appId)?.has(topic)) postTo(appId, { type: 'hub:event', topic, payload });
}

// `worktrees` are the linked worktrees the projects provider folded into this repo.
function setProject(absPath, worktrees = []) {
  projectState = {
    project: absPath,
    encoded: encodeProjectPath(absPath),
    name: basename(absPath),
    worktrees: worktrees.map((p) => ({ path: p, encoded: encodeProjectPath(p) })),
  };
  for (const id of Object.keys(iframes)) sendProject(id);
}

function sendProject(appId) {
  if (!projectState) return;
  sendTopic(appId, 'project.changed', projectState);
}

// Protocol §10. A payload with a string `project` gets the hub's encoded form and short name, as in project.changed.
function onPublish(appId, { topic, payload }) {
  if (!apps[appId].publishes.includes(topic)) return;
  if (payload !== null && !isPlainObject(payload)) return;
  try {
    if (JSON.stringify(payload).length > MAX_EVENT_CHARS) return;
  } catch {
    return;
  }
  const event =
    typeof payload?.project === 'string'
      ? { ...payload, encoded: encodeProjectPath(payload.project), projectName: basename(payload.project) }
      : payload;
  published.set(topic, { from: appId, payload: event });
  if (topic === 'attention.changed') onAttention(appId, event);
  if (topic === 'session.changed') applyTitle();
  for (const id of Object.keys(iframes)) {
    if (id === appId) continue;
    if (id === activeApp) sendTopic(id, topic, event);
    else if (liveApps.get(id)?.has(topic)) missed.set(id, (missed.get(id) ?? new Set()).add(topic));
  }
}

function sendPublished(appId) {
  missed.delete(appId);
  for (const [topic, { from, payload }] of published) if (from !== appId) sendTopic(appId, topic, payload);
}

function sendMissed(appId) {
  for (const topic of missed.get(appId) ?? []) {
    const last = published.get(topic);
    if (last && last.from !== appId) sendTopic(appId, topic, last.payload);
  }
  missed.delete(appId);
}

// Sub-apps can't detect this themselves: inactive iframes are display:none, and a nested
// document's visibilityState still follows the top-level tab. Used for polling/auto-refresh.
function postActiveTo(appId) {
  if (!liveApps.has(appId)) return;
  const active = appId === activeApp;
  if (active) sendMissed(appId);
  postTo(appId, { type: 'hub:active', active });
}

async function init() {
  // Twice: light/dark comes from localStorage and shouldn't wait on the fetch, the accent can't be
  // resolved until the registry arrives with it.
  applyHubTheme();
  showLoading();
  const res = await hubFetch('/api/config');
  const config = await res.json();
  userKeys = config.keys ?? {};
  hubInfo.version = config.version ?? null;
  setApps(config.apps);
  defaultConfigDir = config.defaultConfigDir ?? null;
  activeConfigDir = config.activeConfigDir ?? null;
  if (windowPrevious === activeConfigDir) windowPrevious = null;
  rememberWindowDir();
  configDirSwitch = config.configDirSwitch ?? 'palette';
  setAnimations(config.animations);
  setModSettings(config.modSettings);
  voiceOn = !!config.voice;
  if (config.voice) ({ provider: voiceProvider, hexInstalled: voiceHex } = config.voice);
  voiceCommands = config.voice?.commands ?? [];
  applyTitle(config.activeConfigDir);
  themeVars = config.themeVars ?? {};
  hubThemes = config.themes ?? [];
  actions = config.actions ?? {};
  applyHubTheme();
  buildIframes();
  switchTab(storedTab() ?? tabIds()[0] ?? Object.keys(apps)[0]);
  listenMessages();
  listenKeys();
  window.addEventListener('keydown', onShortcutKey, true);
  const keysOverlay = document.getElementById('shortcuts');
  keysOverlay.addEventListener('mousedown', (e) => {
    if (e.target === keysOverlay) closeShortcuts();
  });
  if (voiceOn) listenVoiceRelease();
  bindPalette();
  bindSettings();
  bindSetup();
  registerSW();
  bindErrorToast();
  if (config.dirFallback) {
    showErrorToast('That config dir was removed', new Error(`Showing ${dirName(activeConfigDir)}`));
  }
  bindAttentionToast();
  showUpdateToast();
  if (!config.onboarding) maybeShowSetup();
  listenHubEvents();
  listenLaunches();
}

// The app window's right-click menu on the taskbar (lib/page-manifest.js) opens /?open=<app id>, or
// /?open=inbox. Any page can link here, so nothing else in the address may name an action.
function openLaunch(url) {
  const open = url.searchParams.get('open');
  if (!open) return;
  if (open === 'inbox') invokeWhenLive({ id: 'launch', action: 'inbox.open' });
  else switchTab(open);
}

// With `launch_handler` focus-existing, Chrome hands the address to this page and loads nothing.
function listenLaunches() {
  const url = new URL(location.href);
  openLaunch(url);
  if (url.searchParams.has('open')) {
    url.searchParams.delete('open');
    history.replaceState(null, '', url);
  }
  // Chrome hands over the last launch again after a reload, at once from setConsumer.
  let replay = performance.getEntriesByType('navigation')[0]?.type === 'reload';
  window.launchQueue?.setConsumer(({ targetURL }) => {
    if (targetURL && !replay) openLaunch(new URL(targetURL));
  });
  replay = false;
}

// EventSource reconnects by itself while the hub is down, but gives up for good on a non-200 answer.
// The stream also tells the hub which dir this window shows, so that dir's pool is not evicted;
// a switch opens a new one.
let hubEvents = null;
let hubBoot = null;
function listenHubEvents() {
  hubEvents?.close();
  const events = new EventSource(`/api/events?dir=${encodeURIComponent(activeConfigDir ?? '')}`);
  hubEvents = events;
  events.addEventListener('boot', (e) => {
    if (hubBoot && e.data !== hubBoot) reloadHub();
    hubBoot = e.data;
  });
  events.addEventListener('dir-removed', reloadHub);
  events.addEventListener('animations', (e) => setAnimations(e.data));
  events.addEventListener('mod-settings', (e) => setModSettings(JSON.parse(e.data)));
  events.addEventListener('voice', (e) => setVoiceProvider(JSON.parse(e.data)));
  events.addEventListener('error', () => {
    if (events.readyState === EventSource.CLOSED && hubEvents === events) setTimeout(listenHubEvents, 2000);
  });
}

// One key, overwritten by each dismissal: a dismissed version stays hidden until a newer one ships.
const UPDATE_DISMISSED_KEY = 'hub-update-dismissed';
const UPDATE_TOAST_MS = 10_000;

async function showUpdateToast() {
  let info;
  try {
    info = await sendJson('GET', '/api/update');
  } catch {
    return;
  }
  openUpdateAfterUpgrade(info);
  const latest = info.update?.latest;
  let dismissed = null;
  try {
    dismissed = localStorage.getItem(UPDATE_DISMISSED_KEY);
  } catch {}
  if (!latest || latest === dismissed) return;
  const toast = document.getElementById('update-toast');
  document.getElementById('update-latest').textContent = latest;
  document.getElementById('update-current').textContent = info.version;
  document.getElementById('update-command').textContent = HUB_UPDATE_COMMAND;
  document.getElementById('update-notes').href = info.update.url;
  let timer = 0;
  const hide = () => {
    clearTimeout(timer);
    hideToast(toast);
  };
  const arm = () => (timer = setTimeout(hide, UPDATE_TOAST_MS));
  toast.addEventListener('mouseenter', () => clearTimeout(timer));
  toast.addEventListener('mouseleave', arm);
  document.getElementById('update-close').addEventListener('click', hide);
  document.getElementById('update-review').addEventListener('click', () => {
    hide();
    openUpdate();
  });
  document.getElementById('update-skip').addEventListener('click', () => {
    try {
      localStorage.setItem(UPDATE_DISMISSED_KEY, latest);
    } catch {}
    hide();
  });
  showToast(toast);
  arm();
}

// A new hub version ships new plugins, so the first load after an upgrade offers to update them.
const LAST_VERSION_KEY = 'hub-last-version';

async function openUpdateAfterUpgrade(info) {
  let last = null;
  try {
    last = localStorage.getItem(LAST_VERSION_KEY);
    localStorage.setItem(LAST_VERSION_KEY, info.version);
  } catch {
    return;
  }
  if (!last || last === info.version) return;
  let data;
  try {
    data = await sendJson('GET', '/api/setup');
  } catch {
    return;
  }
  if (data.pluginsDone || openOverlay) return;
  openSetup(data, 'update', info);
}

function showToast(toast) {
  toast.classList.remove('leaving');
  toast.hidden = false;
}

// A show during the fade cancels the hide.
function hideToast(toast) {
  toast.classList.add('leaving');
  setTimeout(() => {
    if (toast.classList.contains('leaving')) toast.hidden = true;
  }, 200);
}

// Null on success. A 409 with live terminals asks for force: true on the next call.
// op is restart or stop.
function requestAppOp(id, op, force) {
  return requestForcible(`/api/apps/${encodeURIComponent(id)}/${op}`, force, apps[id]?.name ?? id, op);
}

// A 409 with a terminal count means the op would end live terminals; the caller asks for a second press.
async function requestForcible(url, force, name, op, method = 'POST', body = {}) {
  try {
    await sendJson(method, url, { ...body, force });
    return null;
  } catch (err) {
    const n = err.status === 409 && err.data?.terminals;
    if (!n) return { message: `${name} did not ${op}: ${err.message}` };
    const them = n === 1 ? 'it' : 'them';
    return { terminals: n, message: `${name} has ${n} live terminal${n === 1 ? '' : 's'}. A ${op} ends ${them}.` };
  }
}

const ERROR_TOAST_MS = 8_000;
let errorToastTimer = 0;

function hideErrorToast() {
  clearTimeout(errorToastTimer);
  hideToast(document.getElementById('error-toast'));
}

// A 401 means the hub_token cookie no longer matches the token file. Opening /?token=… sets a new
// cookie; reloading lands on the locked page, where the token can be pasted instead.
function showErrorToast(action, err) {
  const unauthorized = err.status === 401;
  document.getElementById('error-title').textContent = unauthorized ? `${action}: hub token rejected` : action;
  document.getElementById('error-detail').textContent = unauthorized
    ? `This browser has an old hub token. Open the link the hub printed in the terminal (${location.origin}/?token=…) to renew it.`
    : err.message;
  document.getElementById('error-actions').hidden = !unauthorized;
  showToast(document.getElementById('error-toast'));
  clearTimeout(errorToastTimer);
  if (!unauthorized) errorToastTimer = setTimeout(hideErrorToast, ERROR_TOAST_MS);
}

// A hold in progress keeps the provider it began with; the next one uses this. A Hex that was just
// installed can have live text, so it gets a new try too.
function setVoiceProvider(state) {
  if (state.provider === voiceProvider && state.hexInstalled === voiceHex) return;
  ({ provider: voiceProvider, hexInstalled: voiceHex } = state);
  voiceStream = true;
  sendActions();
  if (!settingsModal.data?.voice) return;
  settingsModal.data.voice = state;
  if (settingsModal.open) renderSettings();
}

// Hold to talk. Frames forward keydown only, so the press moves focus to the pill on the hub page:
// the release lands there, and focus goes back to the frame after it.
const voice = {
  state: 'idle',
  send: false,
  app: null,
  drafts: false,
  frame: null,
  started: null,
  live: null,
  cancelling: null,
  dictating: null,
  pillTimer: 0,
  helpTimer: 0,
};

function voicePill(text, listening = false) {
  const pill = document.getElementById('voice-pill');
  clearTimeout(voice.pillTimer);
  pill.textContent = text;
  pill.classList.toggle('listening', listening);
  pill.hidden = false;
  return pill;
}

function hideVoicePill(afterMs = 0) {
  clearTimeout(voice.pillTimer);
  voice.pillTimer = setTimeout(() => {
    document.getElementById('voice-pill').hidden = true;
  }, afterMs);
}

const VOICE_HELP_LINGER_MS = 6000;

function helpRow(action, say, hint, what, kind = '') {
  const row = el('div', `voice-help-row ${kind}`.trim());
  row.dataset.action = action;
  const line = el('div', 'say', say);
  if (hint) line.append(' ', el('i', '', hint));
  row.append(line, el('div', 'what', what));
  return row;
}

// Voice runs only what the app on screen handles, so a hold never switches tabs.
const handledHere = (action) => actions[action]?.app === activeApp;
const voiceRowsHere = () => voiceCommands.filter((c) => handledHere(c.action));
const tabName = () => apps[activeApp]?.name ?? 'this tab';

// The voice.context of the app on screen: {title, rows: {action: false to hide the row, or a help text}}.
function voiceContextHere() {
  const last = published.get('voice.context');
  return last?.from === activeApp && isPlainObject(last.payload?.rows) ? last.payload : null;
}

// With a title, the rows the app marks come first and the rest fold into one "Also" line.
function voiceHelpRows(here, ctx) {
  const marks = ctx?.rows ?? {};
  const shown = here.filter((c) => marks[c.action] !== false);
  const row = (c) =>
    helpRow(
      c.action,
      `Hub, ${c.say}`,
      c.param ? `<${c.param}>` : '',
      typeof marks[c.action] === 'string' ? marks[c.action] : c.help,
    );
  if (typeof ctx?.title !== 'string') {
    const draft = helpRow('session.paste', 'anything else', '', 'Typed into the session as a draft', 'other');
    return [...shown.map(row), ...(voice.drafts ? [draft] : [])];
  }
  const folded = [
    ...shown.filter((c) => !marks[c.action]),
    ...(voice.drafts ? [{ action: 'session.paste', say: 'a draft' }] : []),
  ];
  const fold = helpRow(
    folded.map((c) => c.action).join(' '),
    `Also: ${folded.map((c) => c.say).join(', ')}`,
    '',
    '',
    'other fold',
  );
  return [...shown.filter((c) => marks[c.action]).map(row), ...(folded.length ? [fold] : [])];
}

// Open for the whole hold: what the user can say on this tab, with the row the words match lit.
function showVoiceHelp() {
  const panel = document.getElementById('voice-help');
  clearTimeout(voice.helpTimer);
  const ctx = voiceContextHere();
  const asks = typeof ctx?.title === 'string';
  document.getElementById('voice-help-rows').replaceChildren(...voiceHelpRows(voiceRowsHere(), ctx));
  const title = document.getElementById('voice-help-title');
  title.replaceChildren(el('span', '', asks ? ctx.title : `What you can say on ${tabName()}`));
  title.classList.toggle('asks', asks);
  document.getElementById('voice-help-tip').textContent = voice.drafts
    ? 'Enter during the hold sends · Backspace cancels'
    : 'Backspace cancels';
  panel.hidden = false;
}

function hideVoiceHelp(afterMs = 0) {
  clearTimeout(voice.helpTimer);
  voice.helpTimer = setTimeout(() => {
    document.getElementById('voice-help').hidden = true;
  }, afterMs);
}

function markVoiceHelp(action) {
  for (const row of document.getElementById('voice-help-rows').children) {
    row.classList.toggle('on', row.dataset.action.split(' ').includes(action));
  }
}

// Live speech: the page records the mic and the hub relays it to the provider, which answers with
// the text so far. False after the hub answers 501 or the mic is refused: then the provider records.
let voiceStream = true;
const VOICE_RATE = 16000;
const VOICE_CHUNK = VOICE_RATE / 5;
const VOICE_TAP = `registerProcessor('voice-tap', class extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; }
});`;

async function openMic(onSamples) {
  const media = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const ctx = new AudioContext({ sampleRate: VOICE_RATE });
  try {
    const url = URL.createObjectURL(new Blob([VOICE_TAP], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const tap = new AudioWorkletNode(ctx, 'voice-tap');
    tap.port.onmessage = (e) => onSamples(e.data);
    ctx.createMediaStreamSource(media).connect(tap).connect(ctx.destination);
  } catch (err) {
    for (const t of media.getTracks()) t.stop();
    ctx.close();
    throw err;
  }
  return () => {
    for (const t of media.getTracks()) t.stop();
    ctx.close();
  };
}

function startLive() {
  const live = { buf: [], len: 0, queue: Promise.resolve(), close: null, opened: false, sent: '' };
  live.ready = Promise.allSettled([
    sendJson('POST', '/api/voice/stream/start'),
    openMic((samples) => {
      live.buf.push(samples);
      live.len += samples.length;
      if (live.close && live.len >= VOICE_CHUNK) sendAudio(live);
    }),
  ]).then(([started, mic]) => {
    if (started.status === 'fulfilled' && mic.status === 'fulfilled') {
      live.close = mic.value;
      return true;
    }
    if (mic.status === 'fulfilled') mic.value();
    if (started.status === 'fulfilled') sendJson('POST', '/api/voice/stream/cancel').catch(() => {});
    if (started.status === 'rejected' && started.reason.status !== 501) throw started.reason;
    voiceStream = false;
    return false;
  });
  live.finish = async () => {
    live.close();
    sendAudio(live);
    await live.queue;
    return sendJson('POST', heard('/api/voice/stream/finish'));
  };
  live.cancel = async () => {
    live.close();
    await live.queue;
    await sendJson('POST', '/api/voice/stream/cancel');
  };
  return live;
}

const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

// voice.provider 'browser': the browser's speech recognition hears the mic, and the hub gets only
// the text. One text post in flight at a time; a newer result waits for it and replaces older ones.
function startBrowserLive() {
  if (!SpeechRec)
    throw new Error('This browser has no speech recognition. Use Chrome or Edge, or pick Hex in Settings.');
  const rec = new SpeechRec();
  const live = { opened: false, sent: '', text: '', error: null, posting: null, ready: Promise.resolve(true) };
  rec.lang = navigator.language;
  rec.interimResults = true;
  rec.continuous = true;
  live.ended = new Promise((resolve) => (rec.onend = resolve));
  rec.onerror = (e) => (live.error = e.error);
  rec.onresult = (e) => {
    live.text = Array.from(e.results, (r) => r[0].transcript).join('');
    postText(live);
  };
  const settle = async () => {
    while (live.posting) await live.posting;
  };
  live.finish = async () => {
    rec.stop();
    await live.ended;
    await settle();
    if (!live.text && ['not-allowed', 'service-not-allowed', 'network', 'audio-capture'].includes(live.error)) {
      throw new Error(`Speech recognition: ${live.error}`);
    }
    return sendJson('POST', heard('/api/voice/text'), { text: live.text, final: true });
  };
  live.cancel = async () => {
    rec.abort();
    await settle();
  };
  rec.start();
  return live;
}

function postText(live) {
  if (live.posting) return;
  const text = live.text;
  live.posting = sendJson('POST', heard('/api/voice/text'), { text })
    .then((r) => showLive(live, r))
    .catch(() => {})
    .finally(() => {
      live.posting = null;
      if (live.text !== text) postText(live);
    });
}

// Posts run one at a time, so the provider gets the audio in order.
function sendAudio(live) {
  if (!live.len) return;
  const pcm = new Float32Array(live.len);
  let at = 0;
  for (const b of live.buf) {
    pcm.set(b, at);
    at += b.length;
  }
  live.buf = [];
  live.len = 0;
  live.queue = live.queue
    .then(() =>
      hubFetch(heard('/api/voice/stream/audio'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: pcm.buffer,
      }),
    )
    .then((res) => res.json())
    .then((r) => r.ok && showLive(live, r))
    .catch(() => {});
}

function invokeVoice(action, params) {
  onInvoke({ id: 'voice', action, params }, (r) => {
    if (!r.ok) showErrorToast('Voice', new Error(`${action} failed: ${r.reason}`));
  });
}

const canLive = () => Object.hasOwn(actions, 'session.live');
// The server matches only the actions of the tab the hold started on.
const heard = (path) => `${path}?app=${encodeURIComponent(voice.app)}`;
const isDraft = (command) => command?.action === 'session.paste';

// Words typed into the terminal before a phrase was heard come back out of its input box.
function clearTyped(live) {
  if (live.sent) invokeVoice('session.live', { text: '', final: 'true', cancel: 'true' });
  live.sent = '';
}

// "new session" opens the dialog at once; the words after it, or any other words, show in Kanban as they come.
function openOnce(live, newSession) {
  if (!newSession || live.opened) return;
  live.opened = true;
  clearTyped(live);
  invokeVoice('session.new', {});
}

// A command row with `live` names a dialog its app fills as the user speaks: the dialog opens on the
// phrase and takes the command's params live, and the last call carries the final params.
const dialogFor = (action) => {
  const dialog = voiceCommands.find((c) => c.action === action)?.live?.action;
  return dialog && Object.hasOwn(actions, dialog) ? dialog : null;
};

function fillDialog(live, dialog, params = {}) {
  const sent = JSON.stringify(params);
  if (live.dialogSent === sent) return;
  live.dialog = dialog;
  live.dialogSent = sent;
  invokeVoice(dialog, params);
}

function showLive(live, { text, newSession, command, action, params }) {
  if (!canLive() || voice.live !== live || voice.state !== 'listening') return;
  openOnce(live, newSession);
  live.helpOnly = command === 'Hub' && !text;
  const marked = newSession ? 'session.new' : command ? action : text && 'session.paste';
  if (marked !== live.marked) markVoiceHelp(marked);
  live.marked = marked;
  if (command) {
    clearTyped(live);
    const dialog = dialogFor(action);
    if (dialog) fillDialog(live, dialog, params);
    const pill = text && !dialog ? `${command}: ${text}` : command;
    if (pill !== live.pill) voicePill(pill, true);
    live.pill = pill;
    return;
  }
  if (!live.opened && !voice.drafts) return;
  if (text === live.sent) return;
  live.sent = text;
  invokeVoice('session.live', { text });
}

async function finishLive(live) {
  // The final params can wait on a model (a task title), so the dialog shows it is busy.
  if (live.dialog) invokeVoice(live.dialog, { pending: 'true' });
  const r = await live.finish();
  if (!canLive()) return runVoiceCommand(r);
  if (live.dialog) return finishDialog(live, r);
  openOnce(live, r.newSession);
  if (!live.opened && !isDraft(r.command)) {
    clearTyped(live);
    return runVoiceCommand(r);
  }
  hideVoiceHelp();
  invokeVoice('session.live', { text: r.text, final: 'true', submit: String(voice.send && !live.opened) });
  if (live.opened) flashPill('New session');
  else hideVoicePill();
}

// The dialog stays open with the final params for the user to review; Enter during the hold saves it.
function finishDialog(live, r) {
  const c = r.command;
  if (c?.kind === 'invoke' && dialogFor(c.action) === live.dialog) {
    hideVoiceHelp();
    invokeVoice(live.dialog, { ...c.params, final: 'true', submit: String(voice.send) });
    return flashPill(c.label);
  }
  invokeVoice(live.dialog, { final: 'true', cancel: 'true' });
  return runVoiceCommand(r);
}

function flashPill(text) {
  voicePill(text);
  hideVoicePill(1500);
}

function voiceDown() {
  if (voice.state !== 'idle') return;
  voice.drafts = handledHere('session.paste');
  if (!voice.drafts && !voiceRowsHere().length) return flashPill(`No voice commands on ${tabName()}`);
  voice.state = 'listening';
  voice.send = false;
  voice.app = activeApp;
  showVoiceHelp();
  const active = document.activeElement;
  voice.frame = active?.tagName === 'IFRAME' ? active : null;
  voicePill('Listening', true).focus();
  if (voiceInBrowser()) {
    voice.started = null;
    try {
      voice.live = startBrowserLive();
    } catch (err) {
      voice.started = err;
    }
    return;
  }
  voice.live = voiceStream ? startLive() : null;
  const cli = () => {
    voice.started = sendJson('POST', '/api/voice/start').catch((err) => err);
  };
  if (voice.live)
    voice.live.ready.then(
      (ok) => ok || cli(),
      () => {},
    );
  else cli();
}

async function voiceUp() {
  if (voice.state !== 'listening') return;
  voice.state = 'working';
  voice.frame?.focus();
  voice.frame = null;
  voicePill('…');
  const live = voice.live;
  try {
    if (live && (await live.ready)) return await finishLive(live);
    const started = await voice.started;
    if (started instanceof Error) throw started;
    runVoiceCommand(await sendJson('POST', heard('/api/voice/stop')));
  } catch (err) {
    hideVoicePill();
    hideVoiceHelp();
    showErrorToast('Voice', err);
    // Ends Kanban's live text, keeping the words, so the next hold does not erase from a stale start.
    if (live?.sent && canLive()) invokeVoice('session.live', { text: live.sent, final: 'true', submit: 'false' });
    if (live?.dialog) invokeVoice(live.dialog, { final: 'true' });
  } finally {
    voice.live = null;
    voice.state = 'idle';
  }
}

function runVoiceCommand({ text, command = {} }) {
  hideVoiceHelp();
  if (command.kind === 'none') return flashPill('No speech');
  if (command.kind === 'invoke') {
    const draft = isDraft(command);
    invokeVoice(command.action, draft ? { ...command.params, submit: String(voice.send) } : command.params);
    // A paste shows in the session, or in Kanban's copy toast, so the pill does not repeat the text.
    return command.label ? flashPill(command.label) : hideVoicePill();
  }
  hideVoicePill();
  // "Hub" alone asks what to say: the panel stays a while in place of the toast.
  if (voice.live?.helpOnly) return hideVoiceHelp(VOICE_HELP_LINGER_MS);
  showErrorToast("Didn't get that", new Error(`“${text}”`));
}

// `voice.dictate`, an action the hub handles itself: an app's mic gets the provider's text with no command.
const DICTATE = 'voice.dictate';
const HUB_UPDATES = 'hub.updates';
const HUB_RESTART = 'hub.restart';
const HUB_ADDONS = 'hub.addons';
// With the browser provider an app's mic runs its own browser speech, so the hub does not offer it. A
// dictation that runs keeps it, or the app could not stop it.
const hubDictates = () => voiceOn && (!voiceInBrowser() || voice.state === 'dictating');
const HUB_OWNED = {
  [DICTATE]: { available: hubDictates, run: (params, reply) => dictate(params.op, reply) },
  [HUB_UPDATES]: {
    available: () => true,
    run: (_params, reply) => {
      openUpdate();
      reply({ ok: true, handledBy: 'hub' });
    },
  },
  // Kanban's + on the dock rail. The app only opens the list: the user picks and confirms here.
  [HUB_ADDONS]: {
    available: () => Object.hasOwn(apps, 'kanban'),
    run: (_params, reply) => {
      openPalette('app', '+', true);
      reply({ ok: true, handledBy: 'hub' });
    },
  },
  // Runs in the launcher, so a refusal over live terminals asks there for a second Enter.
  [HUB_RESTART]: {
    available: () => true,
    run: (_params, reply) => {
      openPalette('app', `> ${HUB_COMMANDS.find((c) => c.id === HUB_RESTART).name}`);
      restartHub();
      reply({ ok: true, handledBy: 'hub' });
    },
  },
};

async function dictate(op, reply) {
  const busy = op === 'start' ? voice.state !== 'idle' : voice.state !== 'dictating';
  if (busy || !['start', 'stop', 'cancel'].includes(op)) return reply({ ok: false, reason: 'busy' });
  try {
    if (op === 'start') {
      voice.state = 'dictating';
      voicePill('Dictating', true);
      voice.dictating = sendJson('POST', '/api/voice/start');
      await voice.dictating;
      return reply({ ok: true });
    }
    voice.state = 'idle';
    hideVoicePill();
    await voice.dictating?.catch(() => {});
    const r = await sendJson('POST', `/api/voice/${op === 'stop' ? 'dictate' : 'cancel'}`);
    reply({ ok: true, text: r.text ?? '' });
  } catch (err) {
    voice.state = 'idle';
    hideVoicePill();
    reply({ ok: false, reason: err.message });
  }
  if (voiceInBrowser()) sendActions();
}

// Backspace mid-hold drops the recording and what it typed. The state stays 'cancelled' until the
// release, so the held key's auto-repeat does not start a new hold.
async function voiceCancel() {
  voice.state = 'cancelled';
  const live = voice.live;
  voice.live = null;
  flashPill('Cancelled');
  hideVoiceHelp();
  try {
    if (live && (await live.ready)) {
      await live.cancel();
      if (canLive() && (live.sent || live.opened)) {
        invokeVoice('session.live', { text: '', final: 'true', cancel: live.opened ? 'close' : 'true' });
      }
      if (live.dialog) invokeVoice(live.dialog, { final: 'true', cancel: 'true' });
    } else {
      await voice.started;
      await sendJson('POST', '/api/voice/cancel');
    }
  } catch {}
}

// The hold ends when any key of the hub.voice combo comes up, the user's combo included.
function releasesVoice(e) {
  const combo = Object.values(bindings()).find((b) => b.id === 'hub.voice')?.combo ?? 'ctrl+shift+Space';
  const parts = combo.split('+');
  const mod = { Control: 'ctrl', Alt: 'alt', Shift: 'shift', Meta: 'meta' }[e.key];
  return mod ? parts.includes(mod) : comboOf({ key: e.key, code: e.code }) === parts.at(-1);
}

function listenVoiceRelease() {
  document.addEventListener('keydown', (e) => {
    if (voice.state !== 'listening') return;
    if (e.key === 'Enter') {
      e.preventDefault();
      voice.send = true;
      voicePill('Listening · sends on release', true);
      return;
    }
    if (e.key !== 'Backspace') return;
    e.preventDefault();
    voice.cancelling = voiceCancel();
  });
  document.addEventListener('keyup', (e) => {
    if (!releasesVoice(e)) return;
    if (voice.state === 'cancelled') endCancelledHold();
    else voiceUp();
  });
  window.addEventListener('blur', () => {
    // A frame that takes focus mid-hold (Kanban's New session dialog) would get the release.
    const held = voice.state === 'listening' || voice.state === 'cancelled';
    if (held && document.activeElement?.tagName === 'IFRAME') {
      setTimeout(() => document.getElementById('voice-pill').focus());
      return;
    }
    if (voice.state === 'cancelled') return endCancelledHold();
    voiceUp();
  });
}

// A new hold waits for the cancel to finish, or its late stream/cancel would end the new stream.
// Idle before the frame takes focus, so the blur handler does not treat the hold as still held.
async function endCancelledHold() {
  const frame = voice.frame;
  voice.frame = null;
  await voice.cancelling;
  if (voice.state !== 'cancelled') return;
  voice.state = 'idle';
  frame?.focus();
}

function bindErrorToast() {
  document.getElementById('error-close').addEventListener('click', hideErrorToast);
  document.getElementById('error-reload').addEventListener('click', reloadHub);
}

// What the app on screen shows, in the page title and the installed app's own title bar: the open
// session and its project for the app that published it, else the app's name. Then the config dir,
// by basename, when it is not the default one.
function applyTitle(dir = titleDir) {
  titleDir = dir;
  const last = published.get('session.changed');
  const open = last && last.from === activeApp ? last.payload : null;
  const text = (s) => (typeof s === 'string' ? s : '');
  const name = open ? text(open.name) || 'Unnamed session' : (apps[activeApp]?.name ?? 'Claude Code Hub');
  const other = dir && dir !== defaultConfigDir && dirName(dir);
  const detail = [text(open?.projectName), other].filter(Boolean).join(' · ');
  const n = attentionCount();
  document.title = `${n ? `(${n}) ` : ''}${[name, detail].filter(Boolean).join(' · ')}`;
  document.getElementById('titlebar-name').textContent = name;
  document.getElementById('titlebar-detail').textContent = detail;
  const waiting = document.getElementById('titlebar-waiting');
  waiting.hidden = !n;
  waiting.textContent = `${n} waiting`;
}

// attention.changed lists the sessions whose terminal reports blocked. With no tab strip, the
// count goes in the window title and the installed app's taskbar badge. A session that newly
// blocks while its app is off screen gets a toast, at most once per ATTENTION_GAP_MS each,
// and none from the first payload, so a reload does not toast what was already waiting. The
// toast goes when its app comes on screen or the session stops waiting.
const ATTENTION_KINDS = { permission: 'Permission', question: 'Question', auth: 'Sign-in' };
const ATTENTION_ICONS = {
  permission: [['path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }]],
  question: [
    ['circle', { cx: 12, cy: 12, r: 10 }],
    ['path', { d: 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3' }],
    ['path', { d: 'M12 17h.01' }],
  ],
  auth: [
    ['circle', { cx: 7.5, cy: 15.5, r: 5.5 }],
    ['path', { d: 'm21 2-9.6 9.6' }],
    ['path', { d: 'm15.5 7.5 3 3L22 7l-3-3' }],
  ],
  other: [
    ['path', { d: 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9' }],
    ['path', { d: 'M10.3 21a1.94 1.94 0 0 0 3.4 0' }],
  ],
};
const ATTENTION_NOTICES = {
  permission: 'Waits for your permission',
  question: 'Has a question for you',
  auth: 'Needs you to sign in',
};
const ATTENTION_TOAST_MS = 8000;
const ATTENTION_GAP_MS = 30_000;
let titleDir = null;
const attention = new Map();
const attentionToasted = new Map();
let attentionTimer = 0;

const attentionCount = () => [...attention.values()].reduce((n, list) => n + list.length, 0);

function applyAttention() {
  applyTitle();
  const total = attentionCount();
  if (total) navigator.setAppBadge?.(total).catch(() => {});
  else navigator.clearAppBadge?.().catch(() => {});
}

function onAttention(appId, payload) {
  const list = Array.isArray(payload?.blocked) ? payload.blocked : [];
  const blocked = list
    .filter((b) => isPlainObject(b) && typeof b.id === 'string' && b.id.length <= 64 && typeof b.name === 'string')
    .slice(0, 20)
    .map((b) => ({
      id: b.id,
      name: b.name.slice(0, 120),
      kind: Object.hasOwn(ATTENTION_KINDS, b.kind) ? b.kind : null,
    }));
  const seeded = attention.has(appId);
  const before = new Set(attention.get(appId)?.map((b) => b.id));
  attention.set(appId, blocked);
  applyAttention();
  for (const id of before) if (!blocked.some((b) => b.id === id)) closeNotice(id);
  if (seeded) for (const b of blocked) if (!before.has(b.id)) showNotice(b);
  const now = Date.now();
  for (const [id, at] of attentionToasted) if (now - at > ATTENTION_GAP_MS) attentionToasted.delete(id);
  const fresh = blocked.find((b) => !before.has(b.id) && !attentionToasted.has(b.id));
  const toast = document.getElementById('attention-toast');
  if (toast.dataset.app === appId && !blocked.some((b) => b.id === toast.dataset.session)) hideAttentionToast();
  if (!seeded || !fresh || appId === activeApp) return;
  attentionToasted.set(fresh.id, now);
  showAttentionToast(appId, fresh, blocked.length - 1);
}

// Per browser, as the permission is, and read on each use, so a change holds in every open window.
const NOTICES_KEY = 'hub-notifications';
const notices = new Map();

function noticesOn() {
  try {
    return window.Notification?.permission === 'granted' && localStorage.getItem(NOTICES_KEY) === 'on';
  } catch {
    return false;
  }
}

function showNotice({ id, name, kind }) {
  if (document.hasFocus() || !noticesOn()) return;
  const notice = new Notification(name, {
    body: ATTENTION_NOTICES[kind] ?? 'Needs you',
    icon: '/icons/icon-192.png',
    tag: `attention-${id}`,
  });
  notice.addEventListener('click', () => {
    window.focus();
    closeNotice(id);
    hideAttentionToast();
    onInvoke({ id: 'attention', action: 'session.open', params: { session: id } }, () => {});
  });
  notices.set(id, notice);
}

function closeNotice(id) {
  notices.get(id)?.close();
  notices.delete(id);
}

function closeNotices() {
  for (const id of [...notices.keys()]) closeNotice(id);
}

function hideAttentionToast() {
  clearTimeout(attentionTimer);
  const toast = document.getElementById('attention-toast');
  if (!toast.hidden) hideToast(toast);
}

function showAttentionToast(appId, b, others) {
  const toast = document.getElementById('attention-toast');
  document
    .getElementById('attention-icon')
    .replaceChildren(lucideSvg(ATTENTION_ICONS[b.kind] ?? ATTENTION_ICONS.other));
  document.getElementById('attention-title').textContent = b.name;
  document.getElementById('attention-kind').textContent = ATTENTION_KINDS[b.kind] ?? 'Needs you';
  document.getElementById('attention-detail').textContent = `waiting in ${apps[appId]?.name ?? appId}`;
  document.getElementById('attention-more').textContent = others > 0 ? `+${others} more waiting` : '';
  toast.dataset.app = appId;
  toast.dataset.session = b.id;
  const timer = document.getElementById('attention-timer');
  timer.style.animation = 'none';
  void timer.offsetWidth;
  timer.style.animation = '';
  clearTimeout(attentionTimer);
  attentionTimer = setTimeout(hideAttentionToast, ATTENTION_TOAST_MS);
  showToast(toast);
}

function bindAttentionToast() {
  // A click on a notification of a page that is gone does nothing.
  window.addEventListener('pagehide', closeNotices);
  const toast = document.getElementById('attention-toast');
  toast.style.setProperty('--attention-ms', `${ATTENTION_TOAST_MS}ms`);
  toast.addEventListener('mouseenter', () => clearTimeout(attentionTimer));
  toast.addEventListener('mouseleave', () => (attentionTimer = setTimeout(hideAttentionToast, ATTENTION_TOAST_MS / 2)));
  document.getElementById('attention-close').addEventListener('click', hideAttentionToast);
  document
    .getElementById('titlebar-waiting')
    .addEventListener('click', () => onInvoke({ id: 'titlebar', action: 'inbox.open' }, () => {}));
  document.getElementById('attention-open').addEventListener('click', () => {
    hideAttentionToast();
    onInvoke({ id: 'attention', action: 'session.open', params: { session: toast.dataset.session } }, () => {});
  });
}

// After a config-dir switch every child is a new process, possibly on a new port. Reloading each
// iframe from scratch also drops the sub-apps' in-memory project state, which belonged to the old
// dir; the hub's own projectState is cleared for the same reason.
function reloadIframes() {
  loadedApps.clear();
  callOnHello.clear();
  projectState = null;
  published.clear();
  attention.clear();
  closeNotices();
  hideAttentionToast();
  applyAttention();
  missed.clear();
  nestedApps.clear();
  // A new element, because assigning src is only a fragment navigation when the app's URL
  // differs from the new one by the #t= fragment alone, and the old dir's document stays.
  for (const id of Object.keys(iframes)) replaceIframe(id);
}

function replaceIframe(id) {
  const old = iframes[id];
  liveApps.delete(id);
  linkLoads.delete(id);
  loadedApps.delete(id);
  const fresh = makeIframe(id);
  fresh.className = old.className;
  fresh.inert = old.inert;
  const focused = document.activeElement === old;
  old.replaceWith(fresh);
  iframes[id] = fresh;
  if (focused) fresh.focus();
}

// The old document stays live until the new one fires load, and a hub:action sent to it in between is lost.
function loadApp(id, src, { link = false } = {}) {
  liveApps.delete(id);
  if (link) linkLoads.add(id);
  else linkLoads.delete(id);
  iframes[id].src = src;
}

// The terminal token rides in the fragment so it never reaches a server log or a Referer.
function appSrc(id, path = '') {
  const token = apps[id].terminalToken;
  let src = apps[id].url + path;
  const url = NO_MODS && URL.parse(src);
  if (url) {
    url.searchParams.set('nomods', '1');
    src = url.href;
  }
  return src + (token ? `#t=${token}` : '');
}

// From each app's manifest. Before /api/config lands there are none, and the first line is generic.
function loadingVerbs() {
  const own = apps[activeApp]?.loading?.verbs ?? [];
  const verbs = own.length ? own : Object.values(apps).flatMap((a) => a.loading?.verbs ?? []);
  return verbs.length ? verbs : ['Loading…'];
}

let loadingTimer = null;

function showLoading() {
  const verbs = loadingVerbs();
  const text = document.getElementById('loading-text');
  let i = Math.floor(Math.random() * verbs.length);
  text.textContent = verbs[i];
  clearInterval(loadingTimer);
  loadingTimer = setInterval(() => {
    i = (i + 1 + Math.floor(Math.random() * (verbs.length - 1))) % verbs.length;
    text.textContent = verbs[i];
  }, 1200);
  document.getElementById('loading-overlay').classList.remove('fade-out');
}

function hideLoading() {
  clearInterval(loadingTimer);
  document.getElementById('loading-text').textContent = '';
  document.getElementById('loading-overlay').classList.add('fade-out');
}

function makeIframe(id) {
  const iframe = document.createElement('iframe');
  iframe.id = `iframe-${id}`;
  iframe.src = appSrc(id);
  iframe.className = 'hidden';
  iframe.allow = 'clipboard-write; microphone';
  iframe.addEventListener('load', () => onIframeLoad(id));
  return iframe;
}

// A hidden app (`hidden` in config.json) has no tab keys, so its frame loads only when the
// launcher or an action opens it.
function tabIds() {
  return Object.keys(apps).filter((id) => !apps[id].hidden);
}

function addIframe(id) {
  iframes[id] = makeIframe(id);
  document.getElementById('iframe-container').appendChild(iframes[id]);
}

// A deferredStart app's first page load starts it, so its frame waits until the tab opens.
function buildIframes() {
  for (const id of tabIds()) if (!apps[id].deferredStart) addIframe(id);
}

// {<configDir>: '<app id>'}, the tab last open in each config dir.
const TABS_KEY = 'hub-tabs';

function storedTabs() {
  try {
    return JSON.parse(localStorage.getItem(TABS_KEY)) ?? {};
  } catch {
    return {};
  }
}

// Undefined when the dir has no saved tab, or the app is now off or hidden.
function storedTab() {
  const id = storedTabs()[activeConfigDir];
  return tabIds().find((tab) => tab === id);
}

function rememberTab() {
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify({ ...storedTabs(), [activeConfigDir]: activeApp }));
  } catch {}
}

function switchTab(appId) {
  if (!apps[appId]) return;
  if (!iframes[appId]) addIframe(appId);
  if (appId !== activeApp) previousApp = activeApp;
  activeApp = appId;
  applyTitle();
  if (document.getElementById('attention-toast').dataset.app === appId) hideAttentionToast();
  rememberTab();

  for (const [id, iframe] of Object.entries(iframes)) {
    iframe.classList.toggle('hidden', id !== appId);
    postActiveTo(id);
  }

  if (loadedApps.has(appId)) hideLoading();
  else showLoading();

  iframes[appId]?.focus();
}

function onIframeLoad(appId) {
  liveApps.delete(appId);
  loadedApps.add(appId);
  guardedApps.delete(appId);
  if (appId === activeApp) hideLoading();
}

function welcomeFor(data, appId) {
  const common = Array.isArray(data.protocol) ? HUB_PROTOCOLS.filter((v) => data.protocol.includes(v)) : [];
  if (!common.length) return null;
  return {
    type: 'hub:welcome',
    protocol: Math.max(...common),
    ...keyFields(),
    themes: hubThemes,
    actions: actionIds(),
    origins: Object.keys(apps).map(originOf),
    settings: apps[appId]?.settings ?? {},
    animations,
    modSettings,
    voice: voiceOn
      ? voiceCommands.filter((c) => actions[c.action]?.app === appId).map(({ say, help }) => ({ say, help }))
      : [],
  };
}

// Protocol §12.2. An app's settings go to its tab and the pages nested in it, no other app.
function sendSettings(appId, list) {
  if (!apps[appId]) return;
  const settings = Object.fromEntries(list.map((s) => [s.key, s.value]));
  apps[appId].settings = settings;
  const message = { type: 'hub:settings', settings };
  if (liveApps.has(appId)) postTo(appId, message);
  for (const [win, nested] of nestedApps) if (nested.appId === appId) postNested(win, message);
}

// A hub that started before this setting sends no choice and has no hubMotion.
function setAnimations(choice = 'system') {
  window.hubMotion?.set(choice);
  try {
    localStorage.setItem('hub-animations', choice);
  } catch {}
  if (choice === animations) return;
  animations = choice;
  postToAll({ type: 'hub:animations', animations });
}

// The setting values of every mod, by mod id. Each page keeps only those of the mods it loads.
function setModSettings(values = {}) {
  if (JSON.stringify(values) === JSON.stringify(modSettings)) return;
  modSettings = values;
  window.hubMods?.setSettings(values);
  postToAll({ type: 'hub:modSettings', settings: values });
}

function postToAll(message) {
  for (const appId of liveApps.keys()) postTo(appId, message);
  for (const win of nestedApps.keys()) postNested(win, message);
}

const actionIds = () => [...Object.keys(actions), ...Object.keys(HUB_OWNED).filter((id) => HUB_OWNED[id].available())];

function sendActions() {
  postToAll({ type: 'hub:actions', actions: actionIds() });
}

function keyFields() {
  return { forward: Object.keys(bindings()), keys: actionKeys() };
}

// The user's keys after a save in the shortcuts modal, applied without a restart.
function setUserKeys(keys) {
  userKeys = keys ?? {};
  keymap = null;
  postToAll({ type: 'hub:keys', ...keyFields() });
}

const helloTopics = (data) => new Set(Array.isArray(data.subscribes) ? data.subscribes : []);

function onHello(appId, data) {
  const welcome = welcomeFor(data, appId);
  if (!welcome) return;
  liveApps.set(appId, helloTopics(data));
  postTo(appId, welcome);
  sendTheme(appId);
  // A document the hub loaded from an action URL got its project from that URL. The hub's own
  // project would undo the link, so it goes out only with the next change.
  if (!linkLoads.delete(appId)) sendProject(appId);
  sendPublished(appId);
  postActiveTo(appId);
  const call = callOnHello.get(appId);
  callOnHello.delete(appId);
  if (call) onInvoke(call, () => {});
}

// A url such as '@evil.example/' turns the app host into userinfo, and the token rides in the fragment.
function srcOnOrigin(appId, src) {
  return URL.parse(src)?.origin === originOf(appId) ? src : null;
}

function navigateApp(appId, url) {
  const src = srcOnOrigin(appId, appSrc(appId, url));
  if (src) loadApp(appId, src, { link: true });
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function badParams(declared, params) {
  if (!isPlainObject(params)) return true;
  const given = Object.entries(params);
  if (given.some(([name, value]) => !Object.hasOwn(declared, name) || typeof value !== 'string')) return true;
  return Object.entries(declared).some(([name, type]) => type === 'string' && !Object.hasOwn(params, name));
}

// Null when the template names a param the call left out.
function fillUrl(template, params) {
  const slot = /\{([^}]+)\}/g;
  if ([...template.matchAll(slot)].some(([, name]) => !Object.hasOwn(params, name))) return null;
  return template.replace(slot, (_, name) => encodeURIComponent(params[name]));
}

// For a call of the hub's own: the last one for an app that is still loading waits for its hello.
const callOnHello = new Map();
function invokeWhenLive(call) {
  const handler = actions[call.action]?.app;
  if (handler && !liveApps.has(handler)) callOnHello.set(handler, call);
  onInvoke(call, () => {});
}

// Protocol §7. The result does not wait for the handler: the hub queues nothing.
function onInvoke({ id, action, params = {}, open }, send) {
  if (typeof id !== 'string') return;
  const reply = (result) => send({ type: 'hub:result', id, ...result });
  const owned = Object.hasOwn(HUB_OWNED, action) ? HUB_OWNED[action] : null;
  if (owned?.available()) return owned.run(params, reply);
  const spec = typeof action === 'string' && Object.hasOwn(actions, action) ? actions[action] : null;
  if (!spec) return reply({ ok: false, reason: 'unhandled' });
  if (badParams(spec.params, params)) return reply({ ok: false, reason: 'bad-params' });
  const { app: handler, mode, url: template } = spec;
  const url = template && fillUrl(template, params);
  const paneSrc = open === 'pane' && url && srcOnOrigin(handler, apps[handler].url + url);
  if (paneSrc) return reply({ ok: true, handledBy: handler, url: paneSrc });
  // Not again for the app on screen: switchTab focuses the frame and tells the app it is active,
  // which repaints Kanban's terminal, and voice sends several actions a second.
  if (handler !== activeApp) switchTab(handler);
  else if (id !== 'voice') iframes[handler]?.focus();
  if (mode === 'message' && liveApps.has(handler)) {
    postTo(handler, { type: 'hub:action', id, action, params });
  } else if (url && !guardedApps.has(handler)) {
    // Setting src reloads the app, so a guarded app only gets the switch.
    navigateApp(handler, url);
  }
  reply({ ok: true, handledBy: handler });
}

function listenMessages() {
  // Chrome keeps Ctrl+W from the page, so the close prompt is the only way to stop it.
  window.addEventListener('beforeunload', (e) => {
    if (!closeAllowed) e.preventDefault();
  });
  window.addEventListener('message', (e) => {
    const appId = appIdOf(e.source);
    if (!appId) return onNestedMessage(e);
    if (e.origin !== originOf(appId)) return;
    const data = e.data ?? {};
    if (data.type === 'hub:hello') {
      onHello(appId, data);
    } else if (data.type === 'hub:invoke') {
      onInvoke(data, (m) => postTo(appId, m));
    } else if (data.type === 'hub:publish') {
      onPublish(appId, data);
    } else if (data.type === 'hub:keydown') {
      handleForwardedKey(data);
    } else if (data.type === 'hub:closeGuard') {
      if (data.on === true) guardedApps.add(appId);
      else guardedApps.delete(appId);
    } else if (data.type === 'hub:terminalToken') {
      // This hub page may have outlived the restart too, so the cached token is not trusted.
      sendJson('GET', '/api/config')
        .then((cfg) => {
          const token = cfg.apps?.[appId]?.terminalToken;
          if (!token) return;
          apps[appId].terminalToken = token;
          postTo(appId, { type: 'hub:terminalToken', token });
        })
        .catch(() => {});
    } else if (data.type === 'hub:openExternal') {
      openExternal(data);
    } else if (data.type === 'hub:theme') {
      onThemeMessage(data);
    } else if (data.type === 'hub:mod' && typeof data.topic === 'string') {
      // From a mod's code in the app (mod.send) to the same mod on this page, which /mods/hub.js loads.
      window.ClaudeHub?.mod?.emit(data.topic, { app: appId, data: data.data });
    }
  });
}

// Protocol §5.1. A nested page gets the welcome and theme.changed, and may send hello, invoke,
// keydown, openExternal and theme. hub:active, the other topics, publish, closeGuard and the
// terminal token belong to the app's tab, which keeps them per app id.
function onNestedMessage(e) {
  const data = e.data ?? {};
  const known = nestedApps.get(e.source);
  const appId = data.type === 'hub:hello' && underTab(e.source) ? appIdByOrigin(e.origin) : known?.appId;
  if (!appId || e.origin !== originOf(appId)) return;
  if (data.type === 'hub:hello') {
    const welcome = welcomeFor(data, appId);
    if (!welcome) return;
    const topics = helloTopics(data);
    nestedApps.set(e.source, { appId, topics });
    postNested(e.source, welcome);
    sendNestedTheme(e.source);
  } else if (data.type === 'hub:invoke') {
    onInvoke(data, (m) => postNested(e.source, m));
  } else if (data.type === 'hub:keydown') {
    handleForwardedKey(data);
  } else if (data.type === 'hub:openExternal') {
    openExternal(data);
  } else if (data.type === 'hub:theme') {
    onThemeMessage(data);
  }
}

// In the installed PWA window a framed sub-app's own target=_blank opens
// nothing, so the SDK hands external links up to the top frame instead.
function openExternal(data) {
  let url;
  try {
    url = new URL(String(data.url));
  } catch (_) {
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  window.open(url.href, '_blank', 'noopener');
}

function onThemeMessage(data) {
  // colorTheme is optional and sticky.
  if (data.theme !== 'light' && data.theme !== 'dark') return;
  const hasColor = typeof data.colorTheme === 'string' && /^[a-z0-9-]{0,32}$/.test(data.colorTheme);
  const changed = data.theme !== themeState.theme || (hasColor && data.colorTheme !== savedColorTheme());
  if (!changed) return;
  storeTheme(data.theme, hasColor ? data.colorTheme : undefined);
}

function storeTheme(theme, colorTheme) {
  themeState.theme = theme;
  if (colorTheme !== undefined) themeState.colorTheme = colorTheme;
  saveColorThemes((themes) => {
    if (colorTheme !== undefined && activeConfigDir) themes[activeConfigDir] = colorTheme;
  });
  broadcastTheme();
}

// Another window may have themed its own dir since this page loaded, so its map is read again first.
function saveColorThemes(change) {
  themeState.colorThemes = loadThemeState().colorThemes;
  change(themeState.colorThemes);
  localStorage.setItem('hub-theme', JSON.stringify(themeState));
}

// A re-theme restyles a whole app (Cost re-renders its charts), so while the cursor moves only the
// hub page and the app on screen follow it; the end of the preview sends the theme to every app.
function previewColorTheme(id) {
  const before = activeColorTheme();
  previewTheme = id ?? null;
  if (activeColorTheme() === before) return;
  if (previewTheme === null) {
    broadcastTheme();
    return;
  }
  applyHubTheme();
  const payload = themeEvent();
  if (activeApp) sendTopic(activeApp, 'theme.changed', payload);
  for (const win of nestedApps.keys()) sendNestedTheme(win, payload);
}

function broadcastTheme() {
  applyHubTheme();
  const payload = themeEvent();
  // The sender gets the echo too, for the vars.
  for (const id of Object.keys(iframes)) sendTopic(id, 'theme.changed', payload);
  for (const win of nestedApps.keys()) sendNestedTheme(win, payload);
}

function handleForwardedKey(d) {
  const e = {
    key: d.key,
    code: d.code,
    ctrlKey: d.ctrl === true,
    altKey: d.alt === true,
    shiftKey: d.shift === true,
    metaKey: d.meta === true,
  };
  bindings()[comboOf(e)]?.run();
}

// The hub's actions and their default combos. hub.appByNumber is a pattern: {n} is the tab number,
// for the first nine. inPalette: the binding still fires while the palette is open. The ids are the
// keys of config.json `keys`, listed again in lib/keymap.js.
function hubActions() {
  return [
    { id: 'hub.projectPicker', combo: 'ctrl+alt+p', run: () => togglePalette('project'), inPalette: true },
    {
      id: 'hub.configDirPicker',
      combo: 'ctrl+alt+w',
      run: () => (configDirSwitch === 'swap' ? swapConfigDir() : togglePalette('configDir')),
      inPalette: true,
    },
    { id: 'hub.appLauncher', combo: 'ctrl+alt+a', run: () => togglePalette('app'), inPalette: true },
    { id: 'hub.settings', combo: 'ctrl+,', run: () => toggleSettings(), inPalette: true },
    { id: 'hub.prevApp', combo: 'ctrl+alt+ArrowLeft', run: () => cycleTab(-1) },
    { id: 'hub.nextApp', combo: 'ctrl+alt+ArrowRight', run: () => cycleTab(1) },
    { id: 'hub.reload', combo: IS_MAC ? 'shift+meta+r' : 'ctrl+shift+r', run: () => reloadHub(), inPalette: true },
    {
      id: 'hub.appByNumber',
      combo: `${IS_MAC ? 'ctrl+alt' : 'alt'}+{n}`,
      run: (i) => switchTab(tabIds()[i]),
      count: 9,
    },
    { id: 'hub.voice', combo: 'ctrl+shift+Space', off: !voiceOn, run: () => voiceDown() },
  ];
}

// A reload keeps the apps' terminals, and a hub restart asked for it already, so neither needs the
// close prompt.
function reloadHub() {
  closeAllowed = true;
  location.reload();
}

// The one keymap, combo → binding. Its combos are what welcome.forward lists for the apps.
// Built on first use after setApps, so a key press only looks a combo up. userKeys comes checked
// from the server: null unbinds an action, and a combo the user sets is taken from the action
// that has it by default.
function bindings() {
  if (keymap) return keymap;
  const tabs = tabIds().length;
  const own = (b) => Object.hasOwn(userKeys, b.id);
  const expand = (action) => {
    const combo = comboFor(action);
    if (!combo || action.off) return [];
    if (!action.count) return [[combo, { ...action, combo }]];
    return Array.from({ length: Math.min(action.count, tabs) }, (_, i) => {
      const c = combo.replace('{n}', i + 1);
      return [c, { ...action, combo: c, index: i, run: () => action.run(i) }];
    });
  };
  const entries = hubActions().flatMap(expand);
  const userCombos = new Set(entries.filter(([, b]) => own(b)).map(([c]) => c));
  keymap = Object.fromEntries(entries.filter(([c, b]) => own(b) || !userCombos.has(c)));
  return keymap;
}

function comboFor(action) {
  return Object.hasOwn(userKeys, action.id) ? userKeys[action.id] : action.combo;
}

// Action id → its combo, hub.appByNumber as its {n} pattern, or null when no key runs it. What
// welcome.keys lists for the apps' help.
function actionKeys() {
  const bound = new Set(Object.values(bindings()).map((b) => b.id));
  return Object.fromEntries(hubActions().map((a) => [a.id, bound.has(a.id) ? comboFor(a) : null]));
}

function setApps(list) {
  apps = list;
  keymap = null;
}

function appNumberCombo(i) {
  return Object.values(bindings()).find((b) => b.id === 'hub.appByNumber' && b.index === i)?.combo;
}

function comboLabel(combo) {
  return keyParts(combo, IS_MAC).join(IS_MAC ? '' : '+');
}

function cycleTab(delta) {
  const ids = tabIds();
  const idx = ids.indexOf(activeApp);
  switchTab(idx < 0 ? ids.at(delta > 0 ? 0 : -1) : ids[(idx + delta + ids.length) % ids.length]);
}

function listenKeys() {
  document.addEventListener('keydown', (e) => {
    const binding = bindings()[comboOf(e)];
    if (binding?.inPalette) {
      e.preventDefault();
      binding.run();
      return;
    }
    // While the palette or the settings modal is open, its input or buttons own the keyboard — don't
    // let tab shortcuts fire mid-path (Alt+digit especially, since Windows paths contain digits).
    // Escape still closes: bound here as well as on the input so it works wherever focus landed in
    // the hub document.
    if (openOverlay) {
      if (e.key === 'Escape') {
        e.preventDefault();
        openOverlay.back();
      }
      return;
    }
    if (!binding) return;
    e.preventDefault();
    binding.run();
  });
}

async function loadProjects() {
  const list = await sendJson('GET', '/api/projects');
  // kanban sorts alphabetically; a picker wants most-recently-touched first.
  palette.projects = list
    .map((p) => ({
      path: p.path,
      name: basename(p.path),
      parent: parentOf(p.path),
      worktrees: p.worktrees ?? [],
      worktreeNames: (p.worktrees ?? []).map((w) => basename(w).toLowerCase()),
      ts: p.modifiedAt ? Date.parse(p.modifiedAt) : 0,
    }))
    .sort((a, b) => b.ts - a.ts);
}

function subseq(text, q) {
  let i = 0;
  for (const ch of text) {
    if (ch === q[i]) i++;
    if (i === q.length) return true;
  }
  return false;
}

// Matches the full path so worktrees with opaque basenames stay reachable, but ranks basename
// hits above parent-path hits, and within those an exact name, then a prefix, then a word start.
// Rank ties fall back to the recency order set in loadProjects.
// Returns {p, tier} so the renderer can mark the field that actually explains the match instead of
// re-deriving it.
const PATH_RANK = 4;

function projectRows(projects, q) {
  if (!q) return projects.slice(0, 100).map((p) => ({ p, tier: 0 }));
  const rankOf = (p) => {
    const name = p.name.toLowerCase();
    const at = name.indexOf(q);
    if (name === q) return 0;
    if (at === 0) return 1;
    if (at > 0) return /[^a-z0-9]/.test(name[at - 1]) ? 2 : 3;
    const path = p.path.toLowerCase();
    if (path.split(/[/\\]/).includes(q)) return PATH_RANK;
    if (path.includes(q)) return PATH_RANK + 1;
    if (p.worktreeNames.some((w) => w.includes(q))) return PATH_RANK + 2;
    return -1;
  };
  let out = projects.map((p) => ({ p, rank: rankOf(p) })).filter((x) => x.rank >= 0);
  if (out.length === 0) {
    // Subsequence only as a fallback — it would otherwise swamp real substring matches.
    out = projects
      .map((p) => {
        const rank = subseq(p.name.toLowerCase(), q) ? 0 : subseq(p.path.toLowerCase(), q) ? PATH_RANK : -1;
        return { p, rank };
      })
      .filter((x) => x.rank >= 0);
  }
  out.sort((a, b) => a.rank - b.rank || b.p.ts - a.p.ts);
  return out.slice(0, 100).map(({ p, rank }) => ({ p, tier: rank < PATH_RANK ? 0 : 1 }));
}

// The [start, end) slices of `lower` that q matched, mirroring the tiers in projectRows: one
// contiguous range for a substring hit, otherwise the subsequence positions, coalesced so adjacent
// letters share a range. Null when q is absent altogether.
function matchRanges(lower, q) {
  const at = lower.indexOf(q);
  if (at >= 0) return [[at, at + q.length]];
  const ranges = [];
  let qi = 0;
  for (let i = 0; i < lower.length && qi < q.length; i++) {
    if (lower[i] !== q[qi]) continue;
    const last = ranges[ranges.length - 1];
    if (last && last[1] === i) last[1] = i + 1;
    else ranges.push([i, i + 1]);
    qi++;
  }
  return qi === q.length ? ranges : null;
}

// Marks the letters that made this row match, so a hit on an opaque basename explains itself.
// Returns nodes, never HTML — a project path must never be interpolated.
function markMatch(text, q) {
  const ranges = q ? matchRanges(text.toLowerCase(), q) : null;
  if (!ranges) return [document.createTextNode(text)];
  const nodes = [];
  let at = 0;
  for (const [from, to] of ranges) {
    if (from > at) nodes.push(document.createTextNode(text.slice(at, from)));
    nodes.push(el('mark', '', text.slice(from, to)));
    at = to;
  }
  if (at < text.length) nodes.push(document.createTextNode(text.slice(at)));
  return nodes;
}

function markedSpan(className, text, q) {
  const node = el('span', className);
  node.append(...markMatch(text, q));
  return node;
}

function looksLikePath(q) {
  return /[/\\:]/.test(q.trim());
}

function relAge(ts) {
  if (!ts) return '';
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
}

async function loadAppStats() {
  const { hub, apps: appStats } = await sendJson('GET', '/api/apps/stats');
  palette.appStats = appStats;
  hubInfo.plugin = hub.plugin;
}

async function loadConfigDirs() {
  palette.configDirs = await sendJson('GET', '/api/config-dirs');
}

// Removes a dir from the hub's list only; nothing on disk changes. The server refuses the active
// dir, whose row has no remove button.
async function removeConfigDir(dirPath) {
  const request = (force) =>
    requestForcible('/api/config-dirs', force, dirName(dirPath), 'remove', 'DELETE', { path: dirPath });
  if (!(await confirmableOp(`remove\n${dirPath}`, 'Press Ctrl+D again to remove it.', request))) return;
  saveColorThemes((themes) => delete themes[dirPath]);
  await loadConfigDirs().catch(() => {});
  if (palette.open && palette.mode === 'configDir') renderPalette();
}

// Lucide icons (ISC license) for the names the built-in apps and the Inspector use. Any other
// manifest icon shows the app's first letter.
const APP_ICONS = {
  columns: [
    ['rect', { width: 18, height: 18, x: 3, y: 3, rx: 2 }],
    ['path', { d: 'M12 3v18' }],
  ],
  store: [
    ['path', { d: 'm2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7' }],
    ['path', { d: 'M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8' }],
    ['path', { d: 'M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4' }],
    ['path', { d: 'M2 7h20' }],
    [
      'path',
      {
        d: 'M22 7v3a2 2 0 0 1-2 2a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 16 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 12 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 8 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 4 12a2 2 0 0 1-2-2V7',
      },
    ],
  ],
  'dollar-sign': [
    ['line', { x1: 12, x2: 12, y1: 2, y2: 22 }],
    ['path', { d: 'M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6' }],
  ],
  database: [
    ['ellipse', { cx: 12, cy: 5, rx: 9, ry: 3 }],
    ['path', { d: 'M3 5V19A9 3 0 0 0 21 19V5' }],
    ['path', { d: 'M3 12A9 3 0 0 0 21 12' }],
  ],
  'scan-search': [
    ['path', { d: 'M3 7V5a2 2 0 0 1 2-2h2' }],
    ['path', { d: 'M17 3h2a2 2 0 0 1 2 2v2' }],
    ['path', { d: 'M21 17v2a2 2 0 0 1-2 2h-2' }],
    ['path', { d: 'M7 21H5a2 2 0 0 1-2-2v-2' }],
    ['circle', { cx: 12, cy: 12, r: 3 }],
    ['path', { d: 'm16 16-1.9-1.9' }],
  ],
  network: [
    ['rect', { x: 16, y: 16, width: 6, height: 6, rx: 1 }],
    ['rect', { x: 2, y: 16, width: 6, height: 6, rx: 1 }],
    ['rect', { x: 9, y: 2, width: 6, height: 6, rx: 1 }],
    ['path', { d: 'M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3' }],
    ['path', { d: 'M12 12V8' }],
  ],
  'notebook-pen': [
    ['path', { d: 'M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4' }],
    ['path', { d: 'M2 6h4' }],
    ['path', { d: 'M2 10h4' }],
    ['path', { d: 'M2 14h4' }],
    ['path', { d: 'M2 18h4' }],
    [
      'path',
      {
        d: 'M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z',
      },
    ],
  ],
  puzzle: [
    [
      'path',
      {
        d: 'M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z',
      },
    ],
  ],
};

const ROW_ICONS = {
  copy: [
    ['rect', { width: 14, height: 14, x: 8, y: 8, rx: 2 }],
    ['path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }],
  ],
  restart: [
    ['path', { d: 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8' }],
    ['path', { d: 'M21 3v5h-5' }],
  ],
  start: [['polygon', { points: '6 3 20 12 6 21 6 3' }]],
  stop: [['rect', { width: 18, height: 18, x: 3, y: 3, rx: 2 }]],
  palette: [
    ['circle', { cx: 13.5, cy: 6.5, r: 0.5, fill: 'currentColor' }],
    ['circle', { cx: 17.5, cy: 10.5, r: 0.5, fill: 'currentColor' }],
    ['circle', { cx: 8.5, cy: 7.5, r: 0.5, fill: 'currentColor' }],
    ['circle', { cx: 6.5, cy: 12.5, r: 0.5, fill: 'currentColor' }],
    [
      'path',
      {
        d: 'M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 11.994 2z',
      },
    ],
  ],
};

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgNode(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function lucideSvg(shapes) {
  const svg = svgNode('svg', {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  });
  svg.append(...shapes.map(([tag, attrs]) => svgNode(tag, attrs)));
  return svg;
}

function appIcon(app) {
  const shapes = APP_ICONS[app.icon];
  if (!shapes) return el('span', 'palette-icon letter', (app.name || '?').slice(0, 1).toUpperCase());
  const box = el('span', 'palette-icon');
  box.append(lucideSvg(shapes));
  return box;
}

// An app's own rows (`items` in its stats) follow its row and match on their own name.
function appRows(q) {
  const tabs = tabIds();
  const list = Object.entries(apps).flatMap(([id, a]) => [
    { kind: 'app', id, app: a, index: tabs.indexOf(id), name: a.name },
    ...(palette.appStats?.[id]?.items ?? []).map((item) => ({ kind: 'item', id, app: a, item, name: item.name })),
  ]);
  if (!q) return list;
  const hit = list.filter((r) => r.name.toLowerCase().includes(q) || (r.kind === 'app' && r.id.includes(q)));
  return hit.length ? hit : list.filter((r) => subseq(r.name.toLowerCase(), q));
}

function fillItemRow(li, row, q) {
  const { item } = row;
  li.classList.add('palette-item');
  li.append(appIcon({ icon: 'puzzle' }), markedSpan('name', item.name, q), el('span', 'url', item.detail));
  li.append(el('span', 'stats', item.state), el('span', 'age', item.kind || row.app.name));
  if (item.path)
    li.append(rowButton('palette-copy', 'copy', 'c', 'Copy the path (Ctrl+C)', `Copy the path of ${item.name}`));
  for (const op of item.ops) {
    const { key, glyph, title } = ITEM_OPS[op];
    li.append(rowButton(`palette-${op}`, glyph, key, `${title} (Ctrl+${key.toUpperCase()})`, `${title} ${item.name}`));
  }
}

// The ops the hub knows for an app's launcher rows; the app lists which ones each row offers.
const ITEM_OPS = {
  restart: { key: 'r', glyph: 'restart', title: 'Restart', doing: 'Restarting', done: 'Restarted' },
  remove: { key: 'd', glyph: '×', title: 'Remove', doing: 'Removing', done: 'Removed', confirm: true },
};

// Enter runs the row's `open` action only when its own app handles it, so a row cannot drive another app.
const itemOpen = (row) => {
  const open = row.item.open;
  return open && Object.hasOwn(actions, open.action) && actions[open.action].app === row.id ? open : null;
};

const itemKeys = (row) =>
  [
    itemOpen(row) && 'Enter open',
    row.item.path && 'Ctrl+C copy path',
    ...row.item.ops.map((op) => `Ctrl+${ITEM_OPS[op].key.toUpperCase()} ${op}`),
  ]
    .filter(Boolean)
    .join(' · ');

const APP_ROW_KEYS = {
  c: (row) => copyToHint(apps[row.id].url),
  r: (row) => appOpFromPalette(row.id, 'restart'),
  s: (row) => toggleFromPalette(row.id),
};

const ITEM_ROW_KEYS = {
  c: (row) => row.item.path && copyToHint(row.item.path),
  ...Object.fromEntries(Object.entries(ITEM_OPS).map(([op, { key }]) => [key, (row) => itemOpFromPalette(row, op)])),
};

// An op with `confirm` asks once: the same key again on the same row sends it.
async function itemOpFromPalette(row, op) {
  const { id, item } = row;
  if (!item.ops.includes(op)) return;
  const { key, doing, done } = ITEM_OPS[op];
  const confirm = `item\n${op}\n${id}\n${item.id}`;
  if (ITEM_OPS[op].confirm && palette.confirmOp !== confirm) {
    palette.confirmOp = confirm;
    setPaletteHint(`Press Ctrl+${key.toUpperCase()} again to ${op} ${item.name} from ${row.app.name}.`);
    return;
  }
  palette.confirmOp = null;
  setPaletteHint(`${doing} ${item.name}…`);
  let body;
  try {
    body = await withPaletteBusy(() =>
      sendJson('POST', `/api/apps/${encodeURIComponent(id)}/items/${encodeURIComponent(item.id)}/${op}`),
    );
  } catch (err) {
    setPaletteHint(`Could not ${op} ${item.name}: ${err.message}`);
    return;
  }
  setPaletteHint(body?.message ?? `${done} ${item.name}`);
  if (op === 'remove' && palette.appStats?.[id]?.items) {
    palette.appStats[id].items = palette.appStats[id].items.filter((i) => i.id !== item.id);
  } else if (body?.state) item.state = body.state;
  renderPalette();
}

// A click on the button runs the mode's rowKeys entry for `key`, the same as Ctrl+<key>.
function rowButton(className, glyph, key, title, label) {
  const btn = el('button', `palette-btn ${className}`);
  btn.append(ROW_ICONS[glyph] ? lucideSvg(ROW_ICONS[glyph]) : glyph);
  btn.type = 'button';
  btn.title = title;
  btn.setAttribute('aria-label', label);
  btn.dataset.rowKey = key;
  return btn;
}

// The footer shows palette.message, set by an action, else the mode's hint.
function drawPaletteHint() {
  const content = palette.message ?? paletteView().spec.hint ?? '';
  document.getElementById('palette-hint').replaceChildren(...[].concat(content));
}

function setPaletteHint(message) {
  palette.message = message;
  drawPaletteHint();
}

// The plugin in the active config dir: its version, or a ⚠ that opens the update window.
function pluginNode(p) {
  if (p.optional && p.state === 'missing') {
    const note = el('span', 'ver', 'skill not installed');
    note.title = `${p.id} is optional. Type + in the app launcher to install it.`;
    return note;
  }
  const problem = {
    missing: { label: 'plugin not installed', cause: `${p.id} is not installed in this config dir.` },
    disabled: {
      label: `plugin ${p.installed} is off`,
      cause: `${p.id} ${p.installed} is disabled. Enable it with /plugin in Claude Code.`,
    },
    mismatch: {
      label: `plugin ${p.installed}`,
      cause: p.moved
        ? `The skill is installed from its old marketplace. An update moves it to ${p.id}.`
        : `${p.id} ${p.installed} is installed, this version ships ${p.bundled}.`,
    },
  }[p.state];
  if (!problem) return el('span', 'ver', `plugin ${p.installed}`);
  const badge = el('button', 'plugin-warn', `⚠ ${problem.label}`);
  badge.type = 'button';
  badge.title = problem.cause;
  badge.setAttribute('aria-label', problem.cause);
  if (p.state === 'disabled') return badge;
  badge.title += '\nClick to update the plugins.';
  badge.addEventListener('click', (e) => {
    e.stopPropagation();
    openUpdate();
  });
  return badge;
}

async function copyToHint(text) {
  try {
    await navigator.clipboard.writeText(text);
    setPaletteHint(`Copied ${text}`);
  } catch (err) {
    setPaletteHint(`Could not copy ${text}: ${err.message}`);
  }
}

function toggleFromPalette(id) {
  return appOpFromPalette(id, palette.appStats?.[id]?.stopped ? 'start' : 'stop');
}

const APP_OPS = {
  restart: { key: 'R', verb: 'Restarting' },
  start: { key: 'S', verb: 'Starting' },
  stop: { key: 'S', verb: 'Stopping' },
};

// The terminal provider answers 409 with a terminal count; the same key again on the same app sends force.
async function appOpFromPalette(id, op) {
  const name = apps[id]?.name ?? id;
  setPaletteHint(`${APP_OPS[op].verb} ${name}…`);
  const again = `Press Ctrl+${APP_OPS[op].key} again to ${op}.`;
  if (!(await confirmableOp(`${op}\n${id}`, again, (force) => requestAppOp(id, op, force)))) return;
  if (iframes[id]) replaceIframe(id);
  if (op === 'stop') {
    if (palette.appStats) palette.appStats[id] = { ...palette.appStats[id], stopped: true, rss: 0 };
    setPaletteHint(`Stopped ${name}`);
    renderPalette();
    return;
  }
  closePalette();
  switchTab(id);
}

// The same press again, while confirmOp holds its key, sends force. True when the request went through.
async function confirmableOp(key, again, request) {
  const force = palette.confirmOp === key;
  palette.confirmOp = null;
  const failed = await withPaletteBusy(() => request(force));
  if (failed?.terminals) palette.confirmOp = key;
  if (failed) setPaletteHint(failed.terminals ? `${failed.message} ${again}` : failed.message);
  return !failed;
}

const HUB_COMMANDS = [
  {
    id: HUB_RESTART,
    name: 'Restart Hub',
    detail: 'Stops every app and starts a new hub process',
    icon: ROW_ICONS.restart,
    run: restartHub,
  },
  {
    id: 'hub.colorTheme',
    name: 'Color theme',
    detail: 'Previews each theme as you move',
    icon: ROW_ICONS.palette,
    run: () => openPalette('theme'),
  },
];

async function restartHub(again = 'Press Enter again to restart.') {
  setPaletteHint('Restarting the hub…');
  const request = (force) => requestForcible('/api/restart', force, 'The hub', 'restart');
  if (await confirmableOp(HUB_RESTART, again, request))
    setPaletteHint('Restarting the hub. The page reloads when it is back.');
}

const addonView = () => paletteView().spec === PALETTE_MODES.addon;

// The launcher's `+` list. It loads when the user first types +, and nothing here runs before that.
// `session` is the one open in Kanban at that moment, and the list stays on it.
async function loadAddonList() {
  const open = published.get('session.changed')?.payload;
  const session = open?.sessionId ?? null;
  const key = `${activeConfigDir}\n${session}`;
  const last = palette.addons?.key === key ? palette.addons : null;
  const view = {
    key,
    session,
    name: session && (open.name || session.slice(0, 8)),
    rows: last?.rows ?? [],
    hub: last?.hub ?? [],
    restart: last?.restart ?? [],
    project: last?.project,
    blocks: last?.blocks,
    loading: true,
  };
  palette.addons = view;
  if (palette.open && addonView()) renderPalette();
  try {
    // The first answer does not wait for the registry, so installed add-ons show at once.
    for (const registry of ['', '1']) {
      const q = new URLSearchParams({ ...(session && { session }), ...(registry && { registry }) });
      const data = await sendJson('GET', `/api/addons?${q}`);
      if (palette.addons !== view) return;
      view.loading = data.registry === 'pending';
      view.error = data.registryError;
      view.boardError = data.boardError;
      view.project = data.project;
      view.hub = data.hub ?? [];
      view.restart = data.restart ?? [];
      showAddonRows(view, data.addons);
      if (!view.loading) return;
    }
  } catch (err) {
    if (palette.addons !== view) return;
    view.loading = false;
    view.error = err.status === 404 ? 'This hub needs a restart before it can list add-ons.' : err.message;
    if (err.status === 404) view.hub = [];
    showAddonRows(view, err.status === 404 ? [] : view.rows);
  }
}

// The selection stays on its add-on when the registry's rows come in above it.
function showAddonRows(view, rows) {
  const ref = palette.sel ? palette.rows[palette.sel]?.ref : null;
  view.rows = rows;
  drawAddonRows(ref);
}

// `ref` is the row to keep selected.
function drawAddonRows(ref) {
  if (!palette.open || !addonView()) return;
  if (ref) {
    const at = addonRows(addonQuery()).findIndex((r) => r.ref === ref);
    if (at >= 0) palette.sel = at;
  }
  renderPalette();
}

// What the terminal app can open as a new tab in the session: {label, badge, types: [{type, title}]}. The add-on rows
// do not wait for it, and without an answer the group is not there. An app that cannot open them gets no request.
async function loadBlocks() {
  const { key, session } = palette.addons;
  if (!session || palette.addonsOnly || !actions['session.open']?.params?.block) return;
  const list = await sendJson('GET', '/api/terminal/blocks').catch(() => null);
  if (palette.addons?.key !== key) return;
  const ref = palette.rows[palette.sel]?.ref;
  const had = palette.addons.blocks?.types.length;
  palette.addons.blocks = list;
  if (had || list?.types.length) drawAddonRows(ref);
}

const isBlockRow = (row) => row.group === 'block';

function blockRows(q) {
  const blocks = palette.addons?.blocks;
  if (palette.addonsOnly || !blocks) return [];
  return blocks.types
    .filter((b) => subseq(b.title.toLowerCase(), q))
    .map((b) => ({ group: 'block', ref: `block:${b.type}`, name: b.title, type: b.type }));
}

function openBlock({ type }, place) {
  openInSession({ session: palette.addons.session, block: type, ...(place && { place }) });
}

function openInSession(params) {
  closePalette();
  onInvoke({ id: 'launcher', action: 'session.open', params }, () => {});
}

function addonNote() {
  const { error, boardError, loading } = palette.addons ?? {};
  const lines = [boardError && `No add-ons: ${boardError}`, error ?? (loading && 'Loading the registry…')];
  return lines.filter(Boolean).join('\n') || null;
}

const addonQuery = () => paletteView().typed.toLowerCase();

const isHubRow = (row) => row.group === 'hub';

function hubKind(row) {
  const kind = !row.theme ? row.kind : row.changesUi ? 'mod + theme' : 'theme';
  return row.skills && kind !== 'skill' ? `${kind} + skills` : kind;
}

// What the session or the hub has now, then what is installed, then what is used elsewhere, then the rest.
function addonRank(row) {
  if (isHubRow(row)) return row.installed ? 0 : 1;
  if (row.state !== 'none') return 0;
  if (row.installed) return 1;
  return row.group === 'sessions' ? 2 : 3;
}

// A match in the name or id comes before one in the tagline or kind only.
function addonRows(q) {
  const view = palette.addons;
  const byName = (r) => subseq(r.name.toLowerCase(), q) || r.ref.includes(q);
  const byText = (r) => r.tagline?.toLowerCase().includes(q) || (isHubRow(r) && hubKind(r).includes(q));
  const ranked = (rows = []) => {
    const own = rows.toSorted((a, b) => addonRank(a) - addonRank(b));
    return [...own.filter(byName), ...own.filter((r) => !byName(r) && byText(r))];
  };
  return [...ranked(view?.rows), ...blockRows(q), ...(palette.addonsOnly ? [] : ranked(view?.hub))];
}

const ADDON_PLACES = { pane: 'Opens as a tab', rail: 'Opens on the rail' };

function addonButton(text, primary, run) {
  const btn = el('button', `addon-btn${primary ? ' primary' : ''}`, text);
  btn.type = 'button';
  if (typeof run === 'string') btn.dataset.rowKey = run;
  else btn.addEventListener('click', run);
  return btn;
}

// A mask takes the color of the text, and a script or a link in the file cannot run.
function addonGlyph({ icon, iconSvg, name }) {
  // An older hub server sends the path of an SVG icon.
  const short = /\.svg$/i.test(icon ?? '') ? null : icon;
  const glyph = el('span', 'addon-glyph', iconSvg ? '' : [...(short || name)].slice(0, short ? 2 : 1).join(''));
  if (iconSvg) {
    const mark = el('span', 'addon-icon');
    mark.style.setProperty('--icon', `url("data:image/svg+xml,${encodeURIComponent(iconSvg)}")`);
    glyph.append(mark);
  }
  return glyph;
}

function addonHead(li, row, q) {
  const text = el('span', 'addon-text');
  li.classList.add('addon');
  li.append(addonGlyph(row), text);
  const name = markedSpan('name', row.name, q);
  if (row.local) name.append(el('span', 'addon-kind', 'Local'));
  if (isBlockRow(row)) {
    const { badge } = palette.addons.blocks;
    if (badge) name.append(el('span', 'addon-kind', badge));
    text.append(name, el('span', 'addon-sub', 'Opens as a new tab'));
    return;
  }
  if (isHubRow(row)) {
    name.append(el('span', 'addon-kind', hubKind(row)));
    text.append(name, el('span', 'addon-sub', row.tagline ?? ''));
    return;
  }
  const asks = row.needs.map((s) => s.label).join(', ');
  const needs = asks && row.state === 'none' ? `Asks for ${asks}` : null;
  const used = row.group === 'sessions' ? 'Used in your sessions' : null;
  const sub = [ADDON_PLACES[row.place], row.skills && 'Brings skills', used, needs, row.tagline]
    .filter(Boolean)
    .join(' · ');
  text.append(name, el('span', 'addon-sub', sub));
  if (row.place === 'pane' && row.state !== 'global')
    text.append(el('span', 'addon-sub addon-note', 'Every session: each one gets the tab'));
}

function hubState(row) {
  if (row.waits) return row.installed ? 'Restart to load' : 'Restart to unload';
  if (!row.installed) return '';
  return row.off ? 'Installed, off' : 'Installed';
}

function fillHubRow(li, row) {
  li.append(el('span', `addon-state ${row.waits ? 'waits' : 'on'}`, hubState(row)));
  if (!row.installed) li.append(addonButton('Install', true, 'this'));
  else if (row.removable) li.append(addonButton('Remove', false, 'uninstall'));
}

function fillAddonRow(li, row, q) {
  addonHead(li, row, q);
  if (isHubRow(row)) return fillHubRow(li, row);
  if (isBlockRow(row)) return li.append(el('span', 'addon-state', 'Open'));
  const { project } = palette.addons;
  if (row.state !== 'none') {
    const state = el('span', 'addon-state on', inScope(row.state));
    if (row.state === 'project') state.title = project.path;
    li.append(state);
  } else li.append(el('span', 'addon-state addon-rest', 'Add'));
  const more = [
    row.canSession && addonButton('This session', true, 'this'),
    row.canProject && projectButton('This project', false, 'project'),
    row.state !== 'global' && addonButton('Every session', !row.canSession && row.state === 'none', 'every'),
    row.state !== 'none' && offButton(row.state),
  ].filter(Boolean);
  for (const btn of more) btn.classList.add('addon-more');
  li.append(...more);
  if (row.installed) li.append(addonButton('Uninstall', false, 'uninstall'));
}

const inScope = (scope) =>
  scope === 'global'
    ? 'In every session'
    : scope === 'project'
      ? `In project ${palette.addons.project.name}`
      : 'In this session';

function projectButton(text, primary, run) {
  const btn = addonButton(text, primary, run);
  btn.title = `Every session of the project ${palette.addons.project.path}`;
  return btn;
}

const REMOVE_FROM = {
  session: 'Remove from this session',
  project: 'Remove from this project',
  global: 'Remove from every session',
};

function offButton(scope) {
  const btn = addonButton(REMOVE_FROM[scope], false, 'del');
  if (scope === 'project') btn.title = `Every session of the project ${palette.addons.project.path}`;
  return btn;
}

// Why the open session has no project to add to; null when it has one.
function noProject() {
  const { session, project } = palette.addons;
  if (project) return null;
  if (!session) return 'No session is open in Kanban, so there is no project to add it to.';
  if (project === null) return 'Kanban does not know the project of this session yet.';
  return 'Restart the hub to add to a project.';
}

function openAddon(row, session) {
  if (!session) return setPaletteHint('Open a session in Kanban first, then open the add-on there.');
  openInSession({ session, addon: row.open });
}

function addonToSession(row) {
  if (isHubRow(row)) return installHubRow(row);
  if (isBlockRow(row)) return openBlock(row);
  const { session } = palette.addons;
  if (row.state !== 'none') return openAddon(row, session);
  if (row.canSession) return addAddon(row, 'session');
  setPaletteHint(
    session
      ? `${row.name} is installed for every session, so it cannot go to a single one. Ctrl+Enter adds it to every session here.`
      : 'No session is open in Kanban. Ctrl+Enter adds it to every session.',
  );
}

function addonToProject(row) {
  if (isHubRow(row)) return;
  if (isBlockRow(row)) return openBlock(row, 'beside');
  if (row.canProject) return addAddon(row, 'project');
  const { project } = palette.addons;
  const why =
    row.state === 'global'
      ? `${row.name} is already in every session.`
      : (noProject() ??
        (row.state === 'project'
          ? `${row.name} is already in the project ${project.name}.`
          : `${row.name} is installed for every session, so it cannot go to one project. Ctrl+Enter adds it to every session here.`));
  setPaletteHint(why);
}

function addonToAll(row) {
  if (isHubRow(row) || isBlockRow(row)) return;
  if (row.state !== 'global') return addAddon(row, 'global');
  setPaletteHint(`${row.name} is already in every session.`);
}

// One request of the `+` list. `step` is the open step that sent it, null when it comes from the list.
// Gives {data}, or {ask} when the hub wants a confirm first; null when it failed or the user has left.
async function plusRequest(step, { doing, failTitle }, request) {
  const view = palette.addons;
  if (view.busy) return null;
  view.busy = true;
  if (step) step.error = null;
  setPaletteHint(doing);
  if (step) renderAddonStep();
  let answer = null;
  let failed = null;
  try {
    palette.pending = withPaletteBusy(request);
    answer = { data: await palette.pending };
  } catch (err) {
    palette.pending = null;
    if (err.data?.code === 'confirm') answer = { ask: err.data };
    else failed = err;
  }
  view.busy = false;
  const here = palette.open && palette.addons === view && palette.addonStep === step && addonView();
  if (!here) {
    if (failed) showErrorToast(failTitle, failed);
    return null;
  }
  palette.message = null;
  if (!failed) return answer;
  if (step) {
    step.error = failed.message;
    drawPaletteHint();
    renderAddonStep(true);
  } else setPaletteHint(`${failTitle}: ${failed.message}`);
  return null;
}

function plusDone(message) {
  if (palette.back) return dismissPalette();
  palette.addonStep = null;
  setPaletteHint(message);
  renderPalette();
  loadAddonList();
}

function showAddStep(row, scope, set, ask, error = null) {
  palette.addonStep = { row, scope, set, ...ask, error };
  renderAddonStep(true);
}

// The hub answers with the questions to ask first: a first install, a value, a move to every session.
async function addAddon(row, scope, step = null) {
  const view = palette.addons;
  const set = step?.set ?? {};
  const project = scope === 'project' ? view.project.path : undefined;
  const body = {
    ref: row.ref,
    scope,
    session: view.session,
    project,
    // A yes to a move counts for the scope that the step named.
    confirm: (step?.ask ?? []).filter((q) => q !== 'move' || scope === step.scope),
    shown: step?.shown,
    set,
  };
  const text = { doing: `Adding ${row.name}…`, failTitle: `Could not add ${row.name}` };
  const answer = await plusRequest(step, text, () => sendJson('POST', '/api/addons', body));
  if (!answer) return;
  if (answer.ask) {
    const missing = step?.ask.includes('values') && answer.ask.ask.includes('values');
    const error = missing ? (answer.ask.problem ?? 'Fill in each value.') : null;
    showAddStep(row, scope, set, answer.ask, error);
  } else if (scope !== 'global' && answer.data.addon) {
    palette.addonStep = null;
    openAddon({ open: answer.data.addon }, view.session);
  } else {
    const where = { global: 'every session', project: `the project ${project}`, session: 'this session' };
    plusDone(`${row.name} is in ${where[scope]}.${row.skills ? ` ${SKILLS_NOTE}` : ''}`);
  }
}

// An op that asks once: `op.request(false)` gets what to show, and `op.request(true)` does it.
async function confirmedOp(op, step = null) {
  const { row } = op;
  const text = { doing: step ? op.doing : op.asking, failTitle: op.failTitle };
  const answer = await plusRequest(step, text, () => op.request(!!step, step?.shown));
  if (!answer) return;
  if (!answer.ask) return plusDone(op.done(answer.data));
  palette.addonStep = { row, op, shown: answer.ask.shown, lines: op.lines(answer.ask) };
  renderAddonStep(true);
}

const bullets = (items) => {
  const ul = el('ul', '');
  ul.append(...items.map((item) => el('li', '', item)));
  return ul;
};

const SKILLS_NOTE = 'Its skills start in new Claude Code sessions.';
const SKILLS_STAY = 'Its skills stay until you uninstall it.';

function installLines(row, { brings }) {
  const { kind, code, looks, skills, notes, source, sha } = brings;
  const parts = kind === 'feature' ? ['a feature the hub already has, now turned on'] : [...code, ...looks];
  const from = source === 'bundled' || !source ? 'ships with the hub' : source.replace(/^github:/, '');
  return [
    el('div', '', `Install ${row.name}?${code.length ? ' It runs with your rights.' : ''} It brings:`),
    bullets(parts.length ? parts : ['nothing that runs']),
    el('div', 'addon-source', `Source: ${from}${sha ? ` at ${sha.slice(0, 7)}` : ''}`),
    ...notes.map((n) => el('div', '', n)),
    el(
      'div',
      '',
      [kind !== 'plugin' && 'It loads after a hub restart.', skills && SKILLS_NOTE].filter(Boolean).join(' '),
    ),
  ];
}

const REMOVE_NOTES = {
  app: 'Its server stops now. Its tab goes after a hub restart.',
  mod: 'It goes from the pages after a hub restart.',
  feature: 'It stops after a hub restart.',
  addon: 'It goes at once.',
  skill: 'New Claude Code sessions start without it.',
};

function removeLines(row, { goes, stays }) {
  const { kind, code, looks, copy, usage, otherDirs } = goes;
  const n = usage?.sessions ?? 0;
  const inProjects = usage?.projects ?? [];
  const parts = [
    kind === 'feature' && 'the feature, turned off',
    kind === 'skill' && 'its Claude Code plugin, from this config dir',
    usage?.every && 'its place in every session',
    n > 0 && (n === 1 ? 'its place in one session' : `its place in ${n} sessions`),
    ...inProjects.map((p) => `its place in the project ${p}`),
    ...code,
    ...looks,
    otherDirs &&
      (kind === 'addon'
        ? `its place${row.skills ? ' and its skills' : ''} in your other config dirs`
        : 'its plugin in your other config dirs'),
    copy && "the hub's copy of its files",
  ].filter(Boolean);
  const kept = [
    stays.folder && `the linked folder ${stays.folder}`,
    kind === 'skill' ? 'the tool and its tab' : kind === 'feature' ? 'its settings' : 'data that it saved',
    stays.otherDirs && 'its plugin in your other config dirs',
  ].filter(Boolean);
  return [
    el('div', '', `${kind === 'addon' ? 'Uninstall' : 'Remove'} ${row.name}? This goes:`),
    bullets(parts.length ? parts : ['its entry in the hub']),
    el('div', '', 'This stays:'),
    bullets(kept),
    el('div', '', REMOVE_NOTES[kind]),
    kind === 'addon' && row.skills && el('div', '', 'Open Claude Code sessions keep its skills until they restart.'),
  ].filter(Boolean);
}

function installHubRow(row) {
  if (row.installed) return setPaletteHint(`${row.name} is already installed.`);
  return confirmedOp({
    row,
    ok: 'Install',
    asking: `Reading what ${row.name} brings…`,
    doing: `Installing ${row.name}…`,
    failTitle: `Could not install ${row.name}`,
    done: () => `Installed ${row.name}.${row.skills ? ` ${SKILLS_NOTE}` : ''}`,
    request: (_confirm, shown) => sendJson('POST', '/api/extensions', { id: row.id, shown }),
    lines: (ask) => installLines(row, ask),
  });
}

// Off the hub for good. For an add-on, that is every session that has it.
function uninstallRow(row) {
  if (isBlockRow(row)) return;
  if (!row.installed) return setPaletteHint(`${row.name} is not installed.`);
  if (row.removable === false) return setPaletteHint(`${row.name} is not removed from here.`);
  const id = row.id ?? row.ref.replace(/^ext:/, '');
  return confirmedOp({
    row,
    ok: isHubRow(row) ? 'Remove' : 'Uninstall',
    asking: `Reading what ${row.name} brings…`,
    doing: `Removing ${row.name}…`,
    failTitle: `Could not remove ${row.name}`,
    done: ({ leftover }) =>
      `Removed ${row.name}.${leftover ? ` A program still uses ${leftover}, so delete that folder by hand.` : ''}`,
    request: (confirm) => sendJson('DELETE', `/api/extensions/${encodeURIComponent(id)}${confirm ? '?confirm=1' : ''}`),
    lines: (ask) => removeLines(row, ask),
  });
}

function offShared(row) {
  const { session, project } = palette.addons;
  const ofProject = row.state === 'project';
  const from = ofProject ? `the project ${project.name}` : 'every session';
  return confirmedOp({
    row,
    ok: REMOVE_FROM[row.state],
    asking: `Checking ${row.name}…`,
    doing: `Removing ${row.name} from ${from}…`,
    failTitle: `Could not remove ${row.name}`,
    done: () => `Removed ${row.name} from ${from}.`,
    request: (confirm) => {
      const q = new URLSearchParams({ ...(ofProject && { session }), ...(confirm && { confirm: '1' }) });
      return sendJson('DELETE', `/api/addons/${encodeURIComponent(row.shared ?? row.open)}?${q}`);
    },
    lines: ({ stays }) => [
      el(
        'div',
        '',
        `Remove ${row.name}? It goes from every session${ofProject ? ' of this project' : ''}, not only from this one.`,
      ),
      ...(ofProject ? [el('div', 'addon-source', `Project: ${project.path}`)] : []),
      el(
        'div',
        '',
        stays
          ? `It stays installed, so you can add it again.${row.skills ? ` ${SKILLS_STAY}` : ''}`
          : 'Nothing else keeps it, so this deletes it.',
      ),
    ],
  });
}

function addonStepButtons(step) {
  const { row, scope, op } = step;
  const add = (to) => () => addAddon(row, to, step);
  const move = step.ask?.includes('move');
  const { project } = palette.addons;
  const buttons = op
    ? [addonButton(op.ok, true, () => confirmedOp(op, step))]
    : move
      ? [
          scope === 'project'
            ? projectButton('Move to this project', true, add('project'))
            : addonButton('Move to every session', true, add('global')),
        ]
      : [
          row.canSession && addonButton('Add to this session', scope === 'session', add('session')),
          row.canProject && project && projectButton('Add to this project', scope === 'project', add('project')),
          addonButton('Add to every session', scope === 'global', add('global')),
        ].filter(Boolean);
  buttons.push(addonButton('Cancel', false, closeAddonStep));
  for (const b of buttons) b.disabled = palette.addons.busy === true;
  return buttons;
}

const pluginLines = ({ id, runs }) =>
  [
    el('div', '', 'It brings skills. Their plugin runs with your rights in every session of this config dir:'),
    el('code', '', id),
    runs.length && el('div', '', `The plugin also has ${runs.join(' and ')}, which run programs on their own.`),
    el('div', '', SKILLS_NOTE),
  ].filter(Boolean);

function fillAddStep(box, step) {
  const { row } = step;
  if (step.ask.includes('first')) {
    box.append(
      el(
        'div',
        '',
        step.run
          ? 'First install. It runs a server with your rights:'
          : 'First install. It opens a page and runs no server.',
      ),
    );
    if (step.run) box.append(el('code', '', step.run));
    if (step.plugin) box.append(...pluginLines(step.plugin));
    box.append(el('div', 'addon-source', `Source: ${step.source.replace(/^github:/, '')}`));
  }
  if (step.ask.includes('plugin')) box.append(...pluginLines(step.plugin));
  if (step.ask.includes('move')) {
    const n = step.sessions;
    const ofProject = step.scope === 'project';
    const projects = step.projects ?? [];
    const from = [
      ...projects.map((p) => `the project ${p}`),
      n > 0 && `${n === 1 ? 'one session' : `${n} sessions`}${ofProject ? ' of this project' : ''}`,
    ]
      .filter(Boolean)
      .join(', ');
    box.append(
      el(
        'div',
        '',
        `${row.name} is in ${from} now. This moves it to every session${ofProject ? ' of the project' : ''}${step.place === 'pane' ? ', and each one gets the tab' : ''}.`,
      ),
    );
  }
  if (step.scope === 'project' || (row.canProject && !step.ask.includes('move')))
    box.append(el('div', 'addon-source', `This project: ${palette.addons.project.path}, with its worktrees`));
  for (const s of step.needs) {
    const label = el('label', '', s.label);
    const input = settingInput(s, step.set[s.key]);
    input.disabled = palette.addons.busy === true;
    input.addEventListener('input', () => {
      step.set[s.key] = input.value;
    });
    if (s.help) label.append(el('span', 'addon-setting-help', s.help));
    label.append(input);
    box.append(label);
  }
}

function renderAddonStep(focus = false) {
  const step = palette.addonStep;
  const { row } = step;
  const head = el('li', 'palette-row selected');
  addonHead(head, row, '');
  head.append(el('span', 'addon-state', step.ask?.includes('first') ? 'Not installed' : ''));
  const box = el('li', 'addon-step');
  if (step.op) box.append(...step.lines);
  else fillAddStep(box, step);
  if (step.error) box.append(el('div', 'addon-error', step.error));
  const buttons = el('div', 'addon-buttons');
  buttons.append(...addonStepButtons(step));
  box.append(buttons);
  document.getElementById('palette-list').replaceChildren(head, box);
  drawPaletteHint();
  if (!focus) return;
  const fields = [...box.querySelectorAll('label input')];
  (fields.find((f) => !f.value.trim()) ?? fields[0] ?? document.getElementById('palette-input')).focus();
}

function closeAddonStep() {
  if (palette.back) return dismissPalette();
  palette.addonStep = null;
  palette.message = null;
  document.getElementById('palette-input').focus();
  renderPalette();
}

function escapePalette() {
  if (palette.addonStep && !palette.addons.busy) closeAddonStep();
  else dismissPalette();
}

// Tab stays in the step, because Chrome would take it out of the page.
function onAddonStepKey(e) {
  const step = palette.addonStep;
  const onButton = e.target.tagName === 'BUTTON';
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !onButton)) {
    e.preventDefault();
    if (step.op) confirmedOp(step.op, step);
    else if (e.shiftKey && step.row.canProject && !step.ask.includes('move')) addAddon(step.row, 'project', step);
    else addAddon(step.row, e.ctrlKey || e.metaKey ? 'global' : step.scope, step);
  } else if (e.key === 'Tab') {
    e.preventDefault();
    const stops = [...document.querySelectorAll('#palette input, #palette-list button')].filter((n) => !n.disabled);
    const at = stops.indexOf(document.activeElement);
    stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
  }
}

// Takes the add-on off where it is: this session at once, its project or every session after a confirm. The hub keeps it
// installed. One that is in neither place can only be uninstalled.
async function removeAddon(row) {
  const view = palette.addons;
  if (view.busy) return;
  if (isHubRow(row) || isBlockRow(row) || (row.state === 'none' && row.installed)) return uninstallRow(row);
  if (row.state === 'none') return;
  if (row.state !== 'session') return offShared(row);
  // Nothing else keeps an add-on that no extension installed, so its last session asks twice.
  const confirm = `addon\n${row.ref}`;
  if (row.group === 'sessions' && row.sessions + (row.projects?.length ?? 0) <= 1 && palette.confirmOp !== confirm) {
    palette.confirmOp = confirm;
    return setPaletteHint(`No other session has ${row.name}, so this deletes it. Press Delete again to remove it.`);
  }
  palette.confirmOp = null;
  view.busy = true;
  setPaletteHint(`Removing ${row.name}…`);
  const url = `/api/addons/${encodeURIComponent(row.open)}?session=${encodeURIComponent(view.session)}`;
  try {
    await withPaletteBusy(() => sendJson('DELETE', url));
    setPaletteHint(`Removed ${row.name} from this session.${row.installed && row.skills ? ` ${SKILLS_STAY}` : ''}`);
    loadAddonList();
  } catch (err) {
    setPaletteHint(`Could not remove ${row.name}: ${err.message}`);
  } finally {
    view.busy = false;
  }
}

// In the app launcher, a query that starts with '>' lists HUB_COMMANDS and one with '+' the add-ons, matched on
// the text after it.
function paletteView() {
  const typed = palette.query.trim();
  if (palette.mode === 'app' && typed.startsWith('+'))
    return { spec: PALETTE_MODES.addon, typed: typed.slice(1).trimStart() };
  if (palette.mode === 'app' && typed.startsWith('>'))
    return { spec: PALETTE_MODES.command, typed: typed.slice(1).trimStart() };
  return { spec: PALETTE_MODES[palette.mode], typed };
}

// `typed` is the trimmed query, `q` its lowercase form for matching.
const PALETTE_MODES = {
  project: {
    placeholder: 'Search projects or type a path...',
    label: 'Switch project',
    empty: 'No matching project',
    literalLabel: 'Use literal path',
    load: loadProjects,
    rows(typed, q) {
      const rows = projectRows(palette.projects, q).map((x) => ({
        kind: 'project',
        path: x.p.path,
        p: x.p,
        tier: x.tier,
      }));
      if (looksLikePath(typed)) rows.push({ kind: 'literal', path: typed });
      return rows;
    },
    fillRow(li, row, q) {
      // Only the field that ranked the row is marked — otherwise a one-letter query like "c"
      // would light up the "C:" drive letter on every row. Tier 0 is a basename hit.
      li.append(
        markedSpan('name', row.p.name, row.tier === 0 ? q : ''),
        markedSpan('parent', row.p.parent, row.tier === 0 ? '' : q),
        el('span', 'age', relAge(row.p.ts)),
      );
    },
    commit: commitProject,
  },
  configDir: {
    placeholder: 'Pick a Claude config dir or type a path to add...',
    label: 'Switch config dir',
    hint: 'Enter switch · Ctrl+D remove · type a path to add',
    empty: 'No matching config dir',
    literalLabel: 'Add config dir',
    load: loadConfigDirs,
    rows(typed, q) {
      const { dirs, active } = palette.configDirs;
      const rows = dirs
        .filter((d) => !q || d.toLowerCase().includes(q))
        .map((d) => ({ kind: 'dir', path: d, active: d === active }));
      if (looksLikePath(typed) && !dirs.some((d) => d.toLowerCase() === q)) rows.push({ kind: 'literal', path: typed });
      return rows;
    },
    // Enter on the default row must switch, so the cursor lands on the previous dir, else on the
    // dir before the active one, wrapping. With two dirs the palette then behaves like a toggle.
    initialSel(rows) {
      const previous = rows.findIndex((r) => r.path === palette.configDirs.previous);
      if (previous >= 0) return previous;
      const active = rows.findIndex((r) => r.active);
      if (active < 0 || rows.length < 2) return 0;
      return (active - 1 + rows.length) % rows.length;
    },
    fillRow(li, row, q) {
      if (row.kind === 'dir') {
        const name = dirName(row.path);
        const inName = name.toLowerCase().includes(q);
        li.append(markedSpan('name', name, inName ? q : ''), markedSpan('parent', row.path, inName ? '' : q));
      } else li.append(markedSpan('name', row.path, q));
      if (row.active) {
        li.append(el('span', 'age', 'active'));
        return;
      }
      li.append(rowButton('palette-remove', '×', 'd', 'Remove from list (Ctrl+D)', `Remove ${row.path}`));
    },
    rowKeys: { d: (row) => removeConfigDir(row.path) },
    commit: commitConfigDir,
  },
  app: {
    placeholder: 'Search apps, > for commands, + for extensions...',
    label: 'Switch app',
    get hint() {
      const row = palette.rows?.[palette.sel];
      const keys =
        row?.kind === 'item'
          ? itemKeys(row)
          : 'Enter switch · Ctrl+C copy URL · Ctrl+R restart · Ctrl+S start/stop · > commands · + extensions';
      if (!hubInfo.version) return keys;
      const plugin = hubInfo.plugin ? [pluginNode(hubInfo.plugin), ' · '] : [];
      return [`Hub ${hubInfo.version} · `, ...plugin, keys];
    },
    empty: 'No matching app',
    rows: (_typed, q) => appRows(q),
    load: loadAppStats,
    initialSel(rows) {
      const prev = rows.findIndex((r) => r.id === previousApp);
      return prev < 0 ? 0 : prev;
    },
    fillRow(li, row, q) {
      if (row.kind === 'item') {
        fillItemRow(li, row, q);
        return;
      }
      li.append(appIcon(row.app), markedSpan('name', row.app.name, q), el('span', 'url', new URL(row.app.url).host));
      const s = palette.appStats?.[row.id];
      if (s?.version) li.append(el('span', 'ver', s.version));
      if (s?.plugin) li.append(pluginNode(s.plugin));
      if (s?.linked) {
        const badge = el('span', 'linked', 'linked');
        badge.title = 'Runs from a local folder (ext install). Restart (Ctrl+R) loads its code changes.';
        li.append(badge);
      }
      if (s?.slowMs) {
        const badge = el('span', 'slow', 'slow port');
        badge.title = `Its port delays requests by up to ${(s.slowMs / 1000).toFixed(1)} s. Restart (Ctrl+R) moves it to a new port.`;
        li.append(badge);
      }
      const usage = s?.rss ? `${Math.round(s.rss / 1048576)} MB · ${s.cpu}%` : '';
      const stats = el('span', 'stats', s?.stopped ? 'stopped' : usage);
      stats.title = 'Memory and CPU of the app process. Child processes are not counted. 100% is one core.';
      li.append(stats);
      const combo = appNumberCombo(row.index);
      const key = row.id === activeApp ? 'active' : combo ? comboLabel(combo) : row.app.hidden ? 'hidden' : '';
      li.append(el('span', 'age', key));
      li.append(
        rowButton('palette-copy', 'copy', 'c', 'Copy the URL (Ctrl+C)', `Copy the URL of ${row.app.name}`),
        rowButton('palette-restart', 'restart', 'r', 'Restart the app (Ctrl+R)', `Restart ${row.app.name}`),
        s?.stopped
          ? rowButton('palette-toggle', 'start', 's', 'Start the app (Ctrl+S)', `Start ${row.app.name}`)
          : rowButton('palette-toggle', 'stop', 's', 'Stop the app (Ctrl+S)', `Stop ${row.app.name}`),
      );
    },
    rowKeys: Object.fromEntries(
      ['c', 'd', 'r', 's'].map((k) => [k, (row) => (row.kind === 'item' ? ITEM_ROW_KEYS : APP_ROW_KEYS)[k]?.(row)]),
    ),
    commit(row) {
      closePalette();
      const open = row.kind === 'item' && itemOpen(row);
      if (open) onInvoke({ id: 'launcher', action: open.action, params: open.params }, () => {});
      else switchTab(row.id);
    },
  },
  command: {
    hint: 'Enter run',
    empty: 'No matching command',
    rows: (_typed, q) => HUB_COMMANDS.filter((c) => subseq(c.name.toLowerCase(), q)),
    fillRow(li, row, q) {
      const icon = el('span', 'palette-icon');
      icon.append(lucideSvg(row.icon));
      li.append(icon, markedSpan('name', row.name, q), el('span', 'url', row.detail));
    },
    commit: (row) => row.run(),
  },
  addon: {
    get hint() {
      if (palette.addonStep) {
        const { scope, ask, row, op } = palette.addonStep;
        if (op) return `Enter ${op.ok.toLowerCase()} · Esc back`;
        const move = ask.includes('move') ? 'move to ' : '';
        if (scope === 'global') return `Enter ${move}every session · Esc back`;
        const project = row.canProject && palette.addons.project.name;
        if (scope === 'project')
          return `Enter ${move}project ${project}${move ? '' : ' · Ctrl+Enter every session'} · Esc back`;
        return [
          'Enter this session',
          project && `Shift+Enter project ${project}`,
          'Ctrl+Enter every session',
          'Esc back',
        ]
          .filter(Boolean)
          .join(' · ');
      }
      const row = palette.rows?.[palette.sel];
      if (!row) return '';
      const restart = palette.addons.restart.length > 0 && 'Ctrl+R restart hub';
      if (isHubRow(row)) {
        const op = row.installed ? row.removable && 'Delete remove' : 'Enter install';
        return [op, restart].filter(Boolean).join(' · ');
      }
      if (isBlockRow(row))
        return ['Enter open', 'Shift+Enter open beside the current tab', restart].filter(Boolean).join(' · ');
      return [
        palette.addons.session && (row.state !== 'none' ? 'Enter open' : row.canSession && 'Enter add to this session'),
        row.canProject && `Shift+Enter project ${palette.addons.project.name}`,
        row.state !== 'global' && 'Ctrl+Enter every session',
        row.state !== 'none' && `Delete ${REMOVE_FROM[row.state].toLowerCase()}`,
        row.installed && `${row.state === 'none' ? '' : 'Shift+'}Delete uninstall`,
        restart,
      ]
        .filter(Boolean)
        .join(' · ');
    },
    get about() {
      const view = palette.addons;
      if (!view) return '';
      if (!view.session) return 'no session open: every session only';
      const project = view.project
        ? ` in ${view.project.name}`
        : view.project === null
          ? ' · its project is not known'
          : '';
      return `for ${view.name}${project}`;
    },
    get aboutTitle() {
      const project = palette.addons?.project;
      return project ? `Project: ${project.path}` : '';
    },
    get empty() {
      return addonNote() ?? 'No matching extension';
    },
    note: addonNote,
    head(row, before) {
      const title = (r) =>
        isHubRow(r) ? 'For the hub' : isBlockRow(r) ? palette.addons.blocks.label || 'Blocks' : 'For this session';
      return before && title(before) === title(row) ? null : title(row);
    },
    load() {
      const addons = loadAddonList();
      loadBlocks();
      return addons;
    },
    rows: (_typed, q) => addonRows(q),
    fillRow: fillAddonRow,
    rowKeys: {
      this: addonToSession,
      project: addonToProject,
      every: addonToAll,
      del: removeAddon,
      uninstall: uninstallRow,
      ctrlClick: (row) => (isBlockRow(row) ? openBlock(row, 'beside') : addonToSession(row)),
      r: () => palette.addons.restart.length && restartHub('Press Ctrl+R again to restart.'),
    },
    commit: addonToSession,
  },
  theme: {
    placeholder: 'Search color themes...',
    label: 'Color theme',
    hint: '↑↓ preview · Enter keep · Esc cancel',
    empty: 'No matching theme',
    rows: (_typed, q) => hubThemes.filter((t) => subseq(t.label.toLowerCase(), q)),
    initialSel(rows) {
      return Math.max(
        0,
        rows.findIndex((r) => r.id === shownColorTheme()),
      );
    },
    preview: (row) => previewColorTheme(row?.id),
    leave: () => previewColorTheme(null),
    fillRow(li, row, q) {
      const sw = row.swatch?.[themePayload().theme];
      const chip = el('span', 'palette-swatch');
      if (sw) {
        chip.style.background = `linear-gradient(135deg, ${sw.bg} 55%, ${sw.accent} 55%)`;
        chip.style.borderColor = sw.border;
      }
      li.append(chip, markedSpan('name', row.label, q));
      if (row.id === shownColorTheme()) li.append(el('span', 'age', 'current'));
    },
    commit(row) {
      storeTheme(themeState.theme, row.id);
      closePalette();
    },
  },
};

// The hub settings modal (Ctrl+,). Each change is saved at once; data is the last /api/settings answer.
// `dirValues` holds the values the apps store per config dir, by app and key; null until they are read.
const settingsModal = {
  open: false,
  data: null,
  dirValues: null,
  error: null,
  saving: Promise.resolve(),
  section: 'general',
};

const SWITCH_CHOICES = [
  ['palette', 'Open the list', 'Opens the config-dir list. Pick a dir, or type a path to add one.'],
  [
    'swap',
    'Swap to last dir',
    'Switches straight to the dir you used before, with no list. With one dir only, it opens the list.',
  ],
];
const ANIMATION_CHOICES = [
  ['system', 'System'],
  ['on', 'On', 'The hub, its apps and mods show their animations, also when your system asks for less motion.'],
  ['off', 'Off', 'The hub, its apps and mods reduce their animations, whatever your system asks for.'],
];
const VOICE_CHOICES = [
  ['hex', 'Hex'],
  ['browser', 'Browser'],
];
const NOTICE_CHOICES = [
  ['off', 'Off'],
  ['on', 'On'],
];
const SHOW_CHOICES = [
  ['shown', 'Tab'],
  ['hidden', 'Launcher only'],
  ['off', 'Off'],
];
const START_CHOICES = [
  [false, 'With hub'],
  [true, 'On demand'],
];

function toggleSettings() {
  if (settingsModal.open) closeSettings();
  else openSettings();
}

async function openSettings() {
  settingsModal.open = true;
  settingsModal.error = null;
  settingsModal.dirValues = null;
  showOverlay('settings', closeSettings);
  renderSettings();
  document.querySelector('#settings .settings-box').focus();
  const dirValues = sendJson('GET', '/api/settings/dir').catch(() => ({}));
  try {
    settingsModal.data = await sendJson('GET', '/api/settings');
  } catch (err) {
    settingsModal.error = err.message;
  }
  if (settingsModal.open) renderSettings();
  if (settingsModal.data?.autostart) loadAutostart();
  settingsModal.dirValues = await dirValues;
  if (settingsModal.open) renderSettings();
}

function closeSettings() {
  settingsModal.open = false;
  hideOverlay('settings');
}

function saveSetting(patch, redraw) {
  return saveInModal(async () => {
    settingsModal.data = await sendJson('POST', '/api/settings', patch);
    configDirSwitch = settingsModal.data.configDirSwitch;
    setAnimations(settingsModal.data.animations);
    if (settingsModal.data.voice) setVoiceProvider(settingsModal.data.voice);
    const appId = patch.app?.settings && patch.app.id;
    if (appId) sendSettings(appId, settingsModal.data.apps.find((a) => a.id === appId)?.settings ?? []);
  }, redraw);
}

function saveDirSetting(appId, key, value, redraw) {
  return saveInModal(async () => {
    const saved = await sendJson('POST', '/api/settings/dir', { app: appId, key, value });
    const values = settingsModal.dirValues?.[appId];
    if (values) values[key] = saved.value;
  }, redraw);
}

// A click that leaves a text field saves the text between its press and its release. So saves wait
// for each other, and a text field saves with no redraw, which would remove the pressed button.
// Resolves to whether the save worked.
function saveInModal(save, redraw = true) {
  settingsModal.saving = settingsModal.saving.then(async () => {
    let error = null;
    try {
      await save();
    } catch (err) {
      error = err.message;
    }
    settingsModal.error = error;
    if (settingsModal.open && redraw) renderSettings();
    else if (settingsModal.open) renderSettingsStatus();
    return error === null;
  });
  return settingsModal.saving;
}

// A row of buttons that acts as one radio group: Tab reaches the checked one, ← and → change it.
function segmented(name, choices, current, onPick, disabledOf = () => null) {
  const group = el('span', 'seg');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', name);
  for (const [value, label] of choices) {
    const btn = el('button', value === current ? 'on' : '', label);
    btn.type = 'button';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(value === current));
    btn.tabIndex = value === current ? 0 : -1;
    const why = disabledOf(value);
    if (why) {
      btn.disabled = true;
      btn.title = why;
    }
    btn.addEventListener('click', () => value !== current && onPick(value));
    group.append(btn);
  }
  return group;
}

function settingRow(label, control, help) {
  const row = el('div', 'set-row');
  row.append(typeof label === 'string' ? el('span', 'set-label', label) : label, control);
  if (help) {
    const line = el('span', 'set-help');
    line.append(help);
    row.append(line);
  }
  return row;
}

// Both lines show whatever the choice is, so the user reads that Browser is online before the pick.
function voiceRow({ provider, hexInstalled }) {
  const seg = segmented('Speech to text', VOICE_CHOICES, provider, (v) => saveSetting({ voice: { provider: v } }));
  seg.dataset.focus = 'voice';
  const hex = el('div', '', 'Hex: your voice recording stays on this machine.');
  if (!hexInstalled) {
    const link = el('a', '', 'Install Hex');
    link.href = 'https://anoma.ly/hex';
    link.target = '_blank';
    link.rel = 'noopener';
    const missing = el('b', provider === 'hex' ? 'set-error' : '', 'Hex is not installed.');
    hex.append(' ', missing, ' ', link, ', then open Settings again.');
  }
  const help = document.createDocumentFragment();
  help.append(
    hex,
    el(
      'div',
      '',
      'Browser: no install. Chrome or Edge sends your voice recording to an online service while you hold the key.',
    ),
  );
  return settingRow('Speech to text', seg, help);
}

function animationsRow(s) {
  const value = s.animations ?? 'system';
  const why = s.animations === undefined ? 'Restart the hub to use this setting.' : null;
  const seg = segmented(
    'Animations',
    ANIMATION_CHOICES,
    value,
    (v) => saveSetting({ animations: v }),
    () => why,
  );
  seg.dataset.focus = 'animations';
  const [, , help] = ANIMATION_CHOICES.find(([v]) => v === value);
  const followsSystem = `Follows your system's reduced-motion setting ("Animation effects" on Windows, "Reduce motion" on macOS). It asks for ${window.hubMotion?.systemReduces() ? 'less' : 'full'} motion now.`;
  return settingRow('Animations', seg, why ?? help ?? followsSystem);
}

// The last /api/settings/autostart answer, null until it is read. `unread` says why there is none, and
// `saving` is the value on its way.
let autostart = null;

async function loadAutostart() {
  let state;
  try {
    state = await sendJson('GET', '/api/settings/autostart');
  } catch (err) {
    state = { unread: `The hub could not read it: ${err.message}` };
  }
  if (autostart?.saving === undefined) setAutostartState(state);
}

// The start of the tray takes seconds, so this does not wait in `saveInModal`'s queue.
async function saveAutostart(on) {
  const before = autostart;
  const modal = setupModal.open ? setupModal : settingsModal;
  modal.error = null;
  setAutostartState({ ...before, saving: on });
  let state;
  try {
    state = await sendJson('POST', '/api/settings/autostart', { on });
  } catch (err) {
    modal.error = err.message;
    state = err.data?.autostart ?? before;
  }
  setAutostartState(state);
}

// A redraw on another settings page could drop the text in a field there.
function setAutostartState(state) {
  autostart = state;
  if (setupModal.open && setupModal.data) renderSetup();
  if (!settingsModal.open) return;
  if (settingsModal.section === 'general') renderSettings();
  else renderSettingsStatus();
}

// The control and its help, for the settings and the setup checklist. Its buttons stay enabled during a
// save, so the focus stays on them.
function autostartChoice() {
  const state = autostart;
  const saving = state?.saving;
  const where = IS_MAC ? 'menu bar' : 'notification area';
  const unread = state ? state.unread : 'Loading…';
  const seg = segmented(
    'Start when I log on',
    BOOLEAN_CHOICES,
    saving ?? state?.autostart,
    (on) => saving === undefined && saveAutostart(on),
    (on) => unread ?? (on && !state.autostart ? state.blocked : null),
  );
  seg.dataset.focus = 'autostart';
  const on = `The hub starts when you log on, with an icon in the ${where}. To stop the hub, choose Quit in the icon's menu. Off keeps the icon until you quit it.`;
  const off = `On adds an icon to the ${where} now, and starts the hub when you log on. Quit in the icon's menu stops the hub.`;
  let help = unread ?? (state.autostart ? on : (state.blocked ?? off));
  if (saving !== undefined) help = saving ? 'Starting the hub icon…' : 'Turning off…';
  return { seg, help };
}

function autostartRow() {
  const { seg, help } = autostartChoice();
  const label = el('span', 'set-label', 'Start when I log on');
  if (IS_MAC) label.append(el('span', 'key-tag', 'experimental'));
  return settingRow(label, seg, help);
}

function notificationsRow() {
  const permission = window.Notification?.permission;
  const why = !permission
    ? 'This browser has no notifications.'
    : permission === 'denied'
      ? 'The browser blocks notifications for the hub. Allow them in its site settings, then open this page again.'
      : null;
  const seg = segmented('Desktop notifications', NOTICE_CHOICES, noticesOn() ? 'on' : 'off', setNotices, () => why);
  seg.dataset.focus = 'notifications';
  return settingRow(
    'Desktop notifications',
    seg,
    why ??
      'Your system notifies you when a session in the terminal starts to wait for you and the hub is not in front. A click opens the session. For this browser only.',
  );
}

function setNotices(choice) {
  return saveInModal(async () => {
    if (choice === 'on' && Notification.permission !== 'granted') await Notification.requestPermission();
    if (choice === 'on' && Notification.permission !== 'granted') return;
    localStorage.setItem(NOTICES_KEY, choice);
    if (choice === 'off') closeNotices();
  });
}

function renderSettings() {
  const body = document.getElementById('settings-body');
  const s = settingsModal.data;
  const focusKey = document.activeElement?.closest?.('[data-focus]')?.dataset.focus;
  if (!s) {
    body.replaceChildren(el('div', 'set-help', settingsModal.error ?? 'Loading…'));
    document.getElementById('settings-foot').replaceChildren();
    return;
  }

  const dirs = el('section', 'set-sec');
  dirs.append(el('h4', '', 'Config dirs'));
  const key = actionKeys()['hub.configDirPicker'];
  const label = el('span', 'set-label');
  if (key) label.append(kbd(comboLabel(key)), ' does');
  else label.textContent = 'Config-dir key does';
  const sw = SWITCH_CHOICES.find(([v]) => v === s.configDirSwitch);
  const switchSeg = segmented('Config-dir key', SWITCH_CHOICES, s.configDirSwitch, (v) =>
    saveSetting({ configDirSwitch: v }),
  );
  switchSeg.dataset.focus = 'switch';
  dirs.append(settingRow(label, switchSeg, sw[2]));

  const step = el('span', 'step');
  const stepBtn = (text, delta, aria) => {
    const b = el('button', '', text);
    b.type = 'button';
    b.setAttribute('aria-label', aria);
    const n = s.poolSize + delta;
    b.disabled = s.poolSizeFlag || n < 1 || n > s.maxPoolSize;
    b.dataset.focus = `pool${delta}`;
    b.addEventListener('click', () => saveSetting({ poolSize: n }));
    return b;
  };
  step.append(stepBtn('−', -1, 'Fewer'), el('b', '', String(s.poolSize)), stepBtn('+', 1, 'More'), ' dirs');
  const poolHelp = s.poolSizeFlag
    ? 'Set by --pool-size for this run.'
    : s.poolSize === 1
      ? 'Only the active dir runs its apps. Every switch waits a few seconds while the apps start.'
      : `The ${s.poolSize} dirs you used last keep their apps running, so going back to them is instant. Each one runs its own copy of every app. Others start again when you open them (a few seconds).`;
  dirs.append(settingRow('Instant switch-back', step, poolHelp));

  const manage = plainButton('Manage…', 'manage', () => openPalette('configDir'));
  dirs.append(settingRow('Config dirs', manage));

  const hubSec = el('section', 'set-sec');
  hubSec.append(el('h4', '', 'Hub'));
  if (s.autostart) hubSec.append(autostartRow());
  hubSec.append(animationsRow(s), notificationsRow());
  if (s.voice) hubSec.append(voiceRow(s.voice));
  const setup = plainButton('Open…', 'setup', () => openSetup());
  hubSec.append(
    settingRow(
      'Setup checklist',
      setup,
      'Install the app, start when you log on, add config dirs and install plugins.',
    ),
  );
  hubSec.append(
    settingRow(
      'Browse extensions',
      plainButton('Open…', 'extensions', openExtensionList),
      'More tools, apps and themes, in the + list of the app launcher.',
    ),
  );
  const updates = plainButton('Check…', 'updates', () => openUpdate());
  hubSec.append(settingRow('Updates', updates, 'The hub version, and the plugins in every config dir.'));

  const appsSec = el('section', 'set-sec');
  appsSec.append(el('h4', '', 'Apps'));
  const table = el('table', 'set-apps');
  const head = el('tr', '');
  head.append(el('th', '', 'App'), el('th', '', 'Show'), el('th', '', 'Start'));
  table.append(head);
  const onCount = s.apps.filter((a) => a.state !== 'off').length;
  for (const a of s.apps) {
    const tr = el('tr', '');
    const show = segmented(
      `Show ${a.name}`,
      SHOW_CHOICES,
      a.state,
      (v) => saveSetting({ app: { id: a.id, state: v } }),
      (v) => (v === 'off' && a.state !== 'off' && onCount === 1 ? 'At least one app must stay on' : null),
    );
    show.dataset.focus = `show:${a.id}`;
    const start = segmented(
      `Start ${a.name}`,
      START_CHOICES,
      a.deferredStart,
      (v) => saveSetting({ app: { id: a.id, deferredStart: v } }),
      () => (a.state === 'off' ? 'The app is off' : null),
    );
    start.dataset.focus = `start:${a.id}`;
    const showTd = el('td', '');
    showTd.append(show);
    const startTd = el('td', '');
    startTd.append(start);
    tr.append(el('td', '', a.name), showTd, startTd);
    table.append(tr);
  }
  appsSec.append(
    table,
    el(
      'span',
      'set-help',
      '“Launcher only” keeps the app running but gives it no tab or number key; open it from the app launcher. “On demand” starts it the first time you open it.',
    ),
  );
  const keysSec = el('section', 'set-sec');
  keysSec.append(el('h4', '', 'Keyboard shortcuts'));
  const customize = plainButton('Customize…', 'shortcuts', openShortcuts);
  const custom = Object.keys(s.keys ?? {}).length;
  keysSec.append(
    settingRow('Hub keys', customize, custom ? `${custom} changed from the defaults.` : 'All keys are the defaults.'),
  );
  const pages = [
    ['general', 'General', [dirs, hubSec]],
    ['apps', 'Apps', [appsSec]],
    ['keys', 'Keyboard', [keysSec]],
    ...s.apps
      .filter((a) => a.settings || a.dirSettings)
      .map((a) => [`app:${a.id}`, a.name, [settingsSection('app', a)]]),
    ...(s.mods ?? []).map((m) => [`mod:${m.id}`, m.name, [settingsSection('mod', m)]]),
  ];
  const current = pages.find(([id]) => id === settingsModal.section) ?? pages[0];
  settingsModal.section = current[0];
  const nav = el('nav', 'set-nav');
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-orientation', 'vertical');
  for (const page of pages) {
    const tab = el('button', '', page[1]);
    tab.type = 'button';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(page === current));
    tab.tabIndex = page === current ? 0 : -1;
    tab.dataset.focus = 'page';
    tab.addEventListener('click', () => {
      settingsModal.section = page[0];
      renderSettings();
    });
    nav.append(tab);
  }
  const pane = el('div', 'set-pane');
  pane.setAttribute('role', 'tabpanel');
  pane.append(...current[2]);
  body.replaceChildren(nav, pane);
  renderSettingsStatus();

  // A save redraws the modal, so put focus back on the control that had it.
  if (focusKey) {
    const target =
      focusKey === 'page'
        ? nav.querySelector('[aria-selected="true"]')
        : body.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`);
    // A radio group gets its checked button; a button that became disabled hands focus to its neighbour.
    const focusable = target?.matches('button:not(:disabled), input:not(:disabled)')
      ? target
      : (target?.querySelector('[aria-checked="true"]:not(:disabled)') ??
        target?.parentElement.querySelector('button:not(:disabled)'));
    (focusable ?? document.querySelector('#settings .settings-box')).focus();
  } else if (document.activeElement?.matches('#settings .settings-box')) {
    nav.querySelector('[aria-selected="true"]').focus();
  }
}

function renderSettingsStatus() {
  let status = el('span', '', 'Saved as you change it');
  if (settingsModal.error) status = el('span', 'set-error', settingsModal.error);
  else if (settingsModal.data?.restartNeeded)
    status = el('span', 'set-restart', 'Restart the hub to apply app changes');
  const keys = el('span', 'set-keys');
  keys.append(kbd('↑'), kbd('↓'), ' page · ', kbd('Tab'), ' move · ', kbd('←'), kbd('→'), ' change');
  document.getElementById('settings-foot').replaceChildren(status, keys);
}

const BOOLEAN_CHOICES = [
  [false, 'Off'],
  [true, 'On'],
];

function settingControl(setting, value, save, unavailable) {
  if (setting.type === 'text' || setting.type === 'folder') return textField(setting, value, save, unavailable);
  const choices = setting.type === 'boolean' ? BOOLEAN_CHOICES : setting.options.map((o) => [o.value, o.label]);
  return segmented(
    setting.label,
    choices,
    value,
    (v) => save(v),
    () => unavailable,
  );
}

function settingInput(setting, value, className = '') {
  const input = el('input', className);
  input.type = 'text';
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.placeholder = setting.placeholder ?? '';
  input.value = value ?? '';
  return input;
}

function textField(setting, value, save, unavailable) {
  const input = settingInput(setting, value, 'set-text');
  input.setAttribute('aria-label', setting.label);
  input.disabled = !!unavailable;
  input.title = unavailable ?? '';
  let tried = input.value;
  let settled = tried;
  const commit = async () => {
    const text = input.value.trim();
    input.value = text;
    tried = text;
    const ok = await save(text, false);
    if (ok) settled = text;
    return ok;
  };
  input.addEventListener('change', () => {
    if (input.value.trim() !== tried) commit();
  });
  // The first Escape saves and closes only if the save worked. A second one on the same text closes.
  input.addEventListener('keydown', async (e) => {
    const text = input.value.trim();
    if (e.key !== 'Escape' || text === settled) return;
    e.preventDefault();
    e.stopPropagation();
    settled = text;
    if ((await commit()) && input.isConnected) closeSettings();
  });
  return input;
}

// The settings an app or a mod lists in its manifest. They apply at once, with no restart.
function settingsSection(kind, a) {
  const sec = el('section', 'set-sec');
  sec.append(el('h4', '', a.name));
  for (const setting of withDirSettings(a)) {
    const inDir = !!setting.path;
    const value = inDir ? settingsModal.dirValues?.[a.id]?.[setting.key] : setting.value;
    const save = (v, redraw) =>
      inDir
        ? saveDirSetting(a.id, setting.key, v, redraw)
        : saveSetting({ [kind]: { id: a.id, settings: { [setting.key]: v } } }, redraw);
    let unavailable = null;
    if (value === undefined)
      unavailable = settingsModal.dirValues ? `${a.name} is not running or did not answer` : 'Loading…';
    const control = settingControl(setting, value, save, unavailable);
    control.dataset.focus = `${kind}:${a.id}:${setting.key}`;
    sec.append(settingRow(setting.label, control, setting.help));
  }
  return sec;
}

// A dir setting goes right after the setting its `after` names, else at the end.
function withDirSettings({ settings = [], dirSettings = [] }) {
  const list = [...settings];
  for (const s of dirSettings) {
    const i = list.findIndex((x) => x.key === s.after);
    list.splice(i < 0 ? list.length : i + 1, 0, s);
  }
  return list;
}

const ACTION_NAMES = {
  'hub.projectPicker': 'Project picker',
  'hub.configDirPicker': 'Config-dir picker',
  'hub.appLauncher': 'App launcher',
  'hub.settings': 'Settings',
  'hub.prevApp': 'Previous app',
  'hub.nextApp': 'Next app',
  'hub.appByNumber': 'App by number',
  'hub.voice': 'Hold to talk',
  'hub.reload': 'Reload without the close prompt',
};

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'CapsLock', 'Dead', 'Process']);

const shortcuts = { open: false, recording: null, error: null, busy: false, layout: null };

const expandCombo = (c) => (c.includes('{n}') ? Array.from({ length: 9 }, (_, i) => c.replace('{n}', i + 1)) : [c]);

async function openShortcuts() {
  Object.assign(shortcuts, { open: true, recording: null, error: null });
  showOverlay('shortcuts', closeShortcuts);
  renderShortcuts();
  document.querySelector('#shortcuts .settings-box').focus();
  try {
    const [data, layout] = await Promise.all([
      settingsModal.data ?? sendJson('GET', '/api/settings'),
      navigator.keyboard?.getLayoutMap?.(),
    ]);
    settingsModal.data = data;
    shortcuts.layout = layout ?? null;
  } catch (err) {
    shortcuts.error ??= err.message;
  }
  if (shortcuts.open) renderShortcuts();
}

function closeShortcuts() {
  Object.assign(shortcuts, { open: false, recording: null });
  hideOverlay('shortcuts');
}

// Capture phase, so a recorded press never reaches the hub's own bindings or the overlay's Escape.
function onShortcutKey(e) {
  if (!shortcuts.open || shortcuts.busy) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    if (shortcuts.recording) {
      shortcuts.recording = null;
      renderShortcuts();
    } else {
      closeShortcuts();
      settingsModal.section = 'keys';
      openSettings();
    }
    return;
  }
  if (!shortcuts.recording) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat || MODIFIER_KEYS.has(e.key) || e.isComposing) return;
  recordKey(shortcuts.recording, comboOf(e));
}

function recordKey(id, combo) {
  const parts = combo.split('+');
  const fail = (msg) => {
    shortcuts.error = msg;
    renderShortcuts();
  };
  if (parts.length < 2 || parts.at(-1) === '') return fail('Hold Ctrl, Alt, Shift or ⌘ with the key.');
  let value = combo;
  if (id === 'hub.appByNumber') {
    if (!/\+[1-9]$/.test(combo)) return fail('Press the modifiers with a digit, for example Alt+1.');
    value = combo.replace(/[1-9]$/, '{n}');
  }
  const taken = expandCombo(value);
  const keeper = settingsModal.data?.keeps?.find((k) => k.combos.some((c) => taken.includes(c)));
  if (keeper) return fail(`${comboLabel(combo)} is used by ${keeper.name}. Pick another key.`);
  saveKey(id, value);
}

// value: a combo, null for no key, undefined for the default. Another action that has the combo
// loses it, written as null, so the change shows in its row.
async function saveKey(id, value) {
  const next = { ...userKeys };
  const action = hubActions().find((a) => a.id === id);
  if (value === undefined || value === action.combo) delete next[id];
  else next[id] = value;
  const mine = new Set(expandCombo(value ?? action.combo));
  for (const other of hubActions()) {
    const combo = comboFor(other);
    if (other.id !== id && combo && expandCombo(combo).some((c) => mine.has(c))) next[other.id] = null;
  }
  shortcuts.busy = true;
  try {
    settingsModal.data = await sendJson('POST', '/api/settings', { keys: next });
    setUserKeys(settingsModal.data.keys);
    shortcuts.error = null;
  } catch (err) {
    shortcuts.error = err.message;
  } finally {
    shortcuts.busy = false;
    shortcuts.recording = null;
  }
  if (shortcuts.open) renderShortcuts();
}

// The combo as the hub names it, plus the character the user's layout prints on that key when it is
// not Latin: the hub matches such a key by its US position.
function comboNode(combo) {
  const node = el('span', 'key-combo');
  node.append(kbd(comboLabel(combo)));
  const code = codeOf(combo.split('+').at(-1));
  const local = code && shortcuts.layout?.get(code);
  if (local && /[^\x20-\x7e]/.test(local)) node.append(el('span', 'key-local', local));
  return node;
}

function keyButton(text, focus, disabled, onClick) {
  const b = plainButton(text, focus, onClick);
  b.disabled = disabled || shortcuts.busy;
  return b;
}

function renderShortcuts() {
  const body = document.getElementById('shortcuts-body');
  const foot = document.getElementById('shortcuts-foot');
  const s = settingsModal.data;
  const focusKey = document.activeElement?.closest?.('[data-focus]')?.dataset.focus;

  const table = el('table', 'set-apps keys-table');
  const head = el('tr', '');
  head.append(el('th', '', 'Action'), el('th', '', 'Key'), el('th', '', ''));
  table.append(head);
  for (const a of hubActions()) {
    const combo = comboFor(a);
    const custom = Object.hasOwn(userKeys, a.id);
    const tr = el('tr', shortcuts.recording === a.id ? 'recording' : '');
    const name = el('td', '', ACTION_NAMES[a.id] ?? a.id);
    if (a.off) name.append(el('span', 'key-tag', 'voice off'));
    if (custom) name.append(el('span', 'key-tag', 'changed'));
    const key = el('td', '');
    if (shortcuts.recording === a.id) key.append(el('span', 'key-prompt', 'Press keys…'));
    else if (combo) key.append(comboNode(combo));
    else key.append(el('span', 'set-help', 'No key'));
    const btns = el('td', 'key-btns');
    btns.append(
      keyButton('Change', `rec:${a.id}`, false, () => {
        shortcuts.recording = a.id;
        shortcuts.error = null;
        renderShortcuts();
      }),
      keyButton('Reset', `reset:${a.id}`, !custom, () => saveKey(a.id, undefined)),
      keyButton('Off', `off:${a.id}`, !combo, () => saveKey(a.id, null)),
    );
    tr.append(name, key, btns);
    table.append(tr);
  }
  const hubSec = el('section', 'set-sec');
  hubSec.append(el('h4', '', 'Hub'), table);
  for (const line of s?.keyWarnings ?? []) hubSec.append(el('span', 'set-help set-error', line));
  hubSec.append(
    el(
      'span',
      'set-help',
      'Keys match the character on the key. On a layout with no Latin letters, they match the key in the same place on a US keyboard.',
    ),
  );

  const sections = [hubSec];
  for (const app of s?.keeps ?? []) {
    const sec = el('section', 'set-sec');
    sec.append(el('h4', '', `${app.name} keeps`));
    const list = el('div', 'key-keeps');
    for (const c of app.combos) list.append(comboNode(c));
    sec.append(list);
    sections.push(sec);
  }
  body.replaceChildren(...sections);

  const status = shortcuts.error
    ? el('span', 'set-error', shortcuts.error)
    : el('span', '', shortcuts.recording ? 'Press the new key, Esc cancels' : 'Saved as you change it');
  const hints = el('span', 'set-keys');
  hints.append(kbd('Tab'), ' move · ', kbd('Esc'), ' back');
  foot.replaceChildren(status, hints);

  if (focusKey) {
    const target = body.querySelector(`[data-focus="${CSS.escape(focusKey)}"]:not(:disabled)`);
    (target ?? document.querySelector('#shortcuts .settings-box')).focus();
  }
}

function kbd(text) {
  return el('kbd', '', text);
}

// Chrome and Edge fire this once per load, only while the page can be installed and is not yet.
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  if (setupModal.open) renderSetup();
});

const setupModal = {
  open: false,
  mode: 'setup',
  data: null,
  update: null,
  updatedDirs: new Set(),
  error: null,
  busy: null,
  output: null,
  browsing: false,
};
const isInstalledApp = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const IS_SAFARI = /^((?!chrome|android|edg).)*safari/i.test(navigator.userAgent);

// Every step is read from the machine each time, so a step done by hand shows as done. Only
// finishing or skipping is saved. An optional step is a choice: it never counts as open.
function setupSteps(s) {
  if (setupModal.mode === 'update')
    return [
      { id: 'hub', done: !setupModal.update?.update },
      { id: 'plugins', done: s.pluginsDone },
    ];
  const steps = [{ id: 'app', done: isInstalledApp() }];
  if (s.autostart) steps.push({ id: 'autostart', done: !!autostart?.autostart, optional: true });
  steps.push(
    { id: 'dirs', done: s.candidates.length === 0 },
    { id: 'plugins', done: s.pluginsDone },
    { id: 'extensions', done: false, optional: true },
  );
  return steps;
}

function neededSteps(steps) {
  return steps.filter((st) => !st.optional);
}

async function maybeShowSetup() {
  let data;
  try {
    data = await sendJson('GET', '/api/setup');
  } catch {
    return;
  }
  if (neededSteps(setupSteps(data)).every((st) => st.done)) {
    sendJson('POST', '/api/setup', { onboarding: 'done' }).catch(() => {});
    return;
  }
  if (openOverlay) return;
  openSetup(data);
}

async function openSetup(data = null, mode = 'setup', update = null) {
  setupModal.mode = mode;
  setupModal.error = null;
  setupModal.output = null;
  setupModal.updatedDirs.clear();
  setupModal.data = data;
  setupModal.update = update;
  setupModal.browsing = false;
  showSetup();
  const needUpdate = mode === 'update' && !update;
  if (mode === 'setup') loadAutostart();
  if (data && !needUpdate) return;
  try {
    const [setup, info] = await Promise.all([
      data ?? sendJson('GET', '/api/setup'),
      needUpdate ? sendJson('GET', '/api/update') : update,
    ]);
    setupModal.update = info;
    setupModal.data = setup;
  } catch (err) {
    setupModal.error = err.message;
  }
  if (setupModal.open) renderSetup();
}

function showSetup() {
  setupModal.open = true;
  showOverlay('setup', closeSetup);
  renderSetup();
  document.querySelector('#setup .setup-box').focus();
}

function openUpdate() {
  return openSetup(null, 'update');
}

function closeSetup() {
  setupModal.open = false;
  hideOverlay('setup');
}

async function endSetup(value) {
  try {
    await sendJson('POST', '/api/setup', { onboarding: value });
  } catch {}
  closeSetup();
}

async function setupAction(key, fn) {
  if (setupModal.busy) return;
  setupModal.busy = key;
  setupModal.error = null;
  setupModal.output = null;
  renderSetup();
  try {
    const r = await fn();
    if (r?.setup) setupModal.data = r.setup;
    noteUpdatedDirs(r?.results);
  } catch (err) {
    setupModal.error = err.message;
    setupModal.output = err.data?.output ? { step: key.split(':')[0], text: err.data.output } : null;
    if (err.data?.setup) setupModal.data = err.data.setup;
    noteUpdatedDirs(err.data?.results);
  } finally {
    setupModal.busy = null;
  }
  if (setupModal.open) renderSetup();
}

function noteUpdatedDirs(results) {
  for (const r of results ?? []) if (r.ok) setupModal.updatedDirs.add(r.dir);
}

function setupButton(text, key, fn, primary = false) {
  const b = el('button', primary ? 'primary' : '', setupModal.busy === key ? 'Working…' : text);
  b.type = 'button';
  b.disabled = !!setupModal.busy;
  b.dataset.focus = key;
  b.addEventListener('click', () => setupAction(key, fn));
  return b;
}

function installStep(step) {
  const action =
    installPrompt && !step.done
      ? setupButton(
          'Install',
          'app',
          async () => {
            const prompt = installPrompt;
            installPrompt = null;
            await prompt.prompt();
            await prompt.userChoice;
          },
          true,
        )
      : null;
  let desc = 'The hub runs in its own window, with no browser tabs or address bar.';
  if (step.done) desc = 'The hub runs as an installed app.';
  else if (!installPrompt)
    desc += IS_SAFARI
      ? ' In Safari, choose File → Add to Dock.'
      : ' Use the install icon in the address bar, or the browser menu → Install. Already installed? Open it from the Start menu or Applications.';
  return { title: 'Install as an app', desc, action };
}

function autostartStep() {
  const { seg, help } = autostartChoice();
  return { title: 'Start when I log on', tag: IS_MAC ? 'optional, experimental' : 'optional', desc: help, action: seg };
}

function dirsStep(step, s) {
  const list = el('div', 'setup-list');
  for (const d of s.dirs) {
    const item = el('div', 'setup-item');
    item.append(el('code', '', d.path), el('span', 'setup-ok', d.active ? 'active' : 'added'));
    list.append(item);
  }
  for (const path of s.candidates) {
    const item = el('div', 'setup-item');
    const add = setupButton('Add', `dir:${path}`, async () => {
      await sendJson('POST', '/api/config-dirs', { path });
      return { setup: await sendJson('GET', '/api/setup') };
    });
    item.append(el('code', '', path), add);
    list.append(item);
  }
  const desc = step.done
    ? 'The hub lists every Claude config dir it found. Switch dirs with the config-dir key.'
    : 'Found more Claude config dirs. Each dir you add gets its own Kanban, Cost and Memory.';
  return { title: 'Choose Claude config dirs', desc, extra: list };
}

const HUB_UPDATE_COMMAND = 'npm i -g claude-code-hub@latest';

function hubStep(step) {
  const u = setupModal.update;
  if (step.done)
    return { title: 'Update the hub', desc: `Version ${u?.version ?? '?'}. No newer version found on npm.` };
  const item = el('div', 'setup-item');
  const copy = el('button', 'primary', 'Copy');
  copy.type = 'button';
  copy.dataset.focus = 'copy';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(HUB_UPDATE_COMMAND);
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Copy failed';
    }
  });
  const notes = el('a', '', 'Release notes');
  notes.href = u.update.url;
  notes.target = '_blank';
  notes.rel = 'noopener';
  item.append(el('code', '', HUB_UPDATE_COMMAND), copy, notes);
  const list = el('div', 'setup-list');
  list.append(item);
  return {
    title: 'Update the hub',
    tag: `${u.version} → ${u.update.latest}`,
    desc: 'Stop the hub, run this command, then start the hub again. It also updates Kanban, Cost, Marketplace and Memory.',
    extra: list,
  };
}

function pluginNote(p) {
  if (p.state === 'mismatch' && p.moved) return `${p.name}: moves to the hub's marketplace`;
  if (p.state === 'mismatch') return `${p.name}: ${p.installed} → ${p.bundled}`;
  if (p.state !== 'missing') return `${p.name}: turned off`;
  return `${p.name}: not installed${p.optional ? ' (optional)' : ''}`;
}

function pluginsStep(step, s) {
  const update = setupModal.mode === 'update';
  const hasWork = (d) => (update ? d.pending : d.offered);
  const install = (where) => sendJson('POST', '/api/setup/plugins', { ...where, optional: !update });
  const list = el('div', 'setup-list');
  for (const d of s.dirs) {
    const item = el('div', 'setup-item');
    const right = hasWork(d)
      ? setupButton(update ? 'Update' : 'Install', `plugins:${d.path}`, () => install({ dir: d.path }))
      : el('span', 'setup-ok good', update ? '✓ up to date' : '✓ installed');
    item.append(el('code', '', d.path), right);
    const notes = d.plugins.filter((p) => p.state !== 'ok').map(pluginNote);
    if (notes.length) item.append(el('span', 'set-help', notes.join(' · ')));
    list.append(item);
  }
  if (setupModal.updatedDirs.size)
    list.append(
      el(
        'div',
        'setup-notice',
        `Restart open Claude sessions in these dirs to load the new plugins: ${[...setupModal.updatedDirs].join(', ')}`,
      ),
    );
  const action =
    s.dirs.filter(hasWork).length > 1
      ? setupButton(
          update ? 'Update all dirs' : 'Install in all dirs',
          'plugins:all',
          () => install({ all: true }),
          true,
        )
      : null;
  return {
    title: update ? 'Update plugins' : 'Install plugins',
    desc: update
      ? 'The hub plugin and the app plugins in every config dir. A dir that fails does not stop the others.'
      : 'Kanban shows live agent activity only in a dir with its plugin. Open sessions keep the old plugin until they restart.',
    action,
    extra: list,
  };
}

const SETUP_EXTENSIONS = [
  ['git-changes', 'Git Changes', "See what changed in the session's repository"],
  ['judgment-calls', 'Judgment Calls', 'The choices the agent made for you: keep, change or discuss'],
  ['hubsidian', 'Hubsidian', "Read and comment on the agent's notes beside the session"],
  ['excalidraw', 'Excalidraw', 'Draw with the agent beside the session'],
  ['file-explorer', 'File Explorer', "Browse the session's folder and open its files"],
];

const openExtensionList = () => openPalette('app', '+');

function extensionsStep() {
  const { browsing } = setupModal;
  const action = plainButton(browsing ? 'Close' : 'Browse', 'extensions', toggleSetupExtensions);
  action.setAttribute('aria-expanded', String(browsing));
  return {
    title: 'Add extensions',
    tag: 'optional',
    desc: 'Extra tools for your sessions. You can add them at any time with + in the app launcher.',
    action,
    extra: browsing ? setupExtensionList() : null,
  };
}

function setupExtensionList() {
  const list = el('div', 'setup-list');
  for (const [id, name, text] of SETUP_EXTENSIONS) {
    const row = palette.addons.rows.find((r) => r.ref === `ext:${id}`);
    if (!row) continue;
    const item = el('div', 'setup-item');
    item.append(el('b', '', name));
    if (row.installed || row.state !== 'none') item.append(el('span', 'setup-ok good', '✓ installed'));
    else {
      const key = `extensions:${id}`;
      const add = setupButton('Add', key, () => askSetupExtension({ ...row, name }, key));
      add.setAttribute('aria-label', `${add.textContent} ${name}`);
      item.append(add);
    }
    item.append(el('span', 'set-help', text));
    list.append(item);
  }
  const note = addonNote();
  if (note) list.append(el('div', 'set-help', note));
  const more = el('div', 'setup-item');
  more.append(el('span', 'setup-ok', 'More in the app launcher'), plainButton('See all', 'all', openExtensionList));
  list.append(more);
  return list;
}

async function toggleSetupExtensions() {
  setupModal.browsing = !setupModal.browsing;
  const loading = setupModal.browsing && loadAddonList();
  renderSetup();
  await loading;
  if (!setupModal.open || !setupModal.browsing) return;
  renderSetup();
  document.querySelector('#setup .setup-step:last-child').scrollIntoView({ block: 'nearest' });
}

// The checklist has no session, so an add is for every session. The palette asks the question, as for the `+` list.
async function askSetupExtension(row, key) {
  let ask;
  try {
    await sendJson('POST', '/api/addons', { ref: row.ref, scope: 'global' });
  } catch (err) {
    if (err.data?.code !== 'confirm') throw new Error(`Could not add ${row.name}: ${err.message}`);
    ask = err.data;
  }
  if (!ask) return loadAddonList();
  if (!setupModal.open) return;
  showPalette('app', '+');
  palette.back = () => backToSetup(key);
  showAddStep({ ...row, canSession: false, canProject: false }, 'global', {}, ask);
}

async function backToSetup(key) {
  const { pending } = palette;
  showSetup();
  focusSetup(key);
  if (!pending) return;
  await setupAction(key, async () => {
    await pending.catch(() => {});
    await loadAddonList();
  });
  if (setupModal.open) focusSetup('extensions');
}

const SETUP_STEP_VIEWS = {
  app: installStep,
  autostart: autostartStep,
  dirs: dirsStep,
  plugins: pluginsStep,
  extensions: extensionsStep,
  hub: hubStep,
};

const SETUP_MODES = {
  setup: {
    title: 'Welcome to Claude Code Hub',
    sub: 'A few quick steps make the hub feel like a desktop app.',
    status: 'Skip any step. Open this again from Hub settings.',
    end: (allDone) => [allDone ? 'Finish' : 'Skip setup', () => endSetup(allDone ? 'done' : 'skipped')],
  },
  update: {
    title: 'Updates',
    sub: 'Nothing changes until you click. Restart the hub by hand.',
    status: 'Open this again from Hub settings → Updates.',
    end: () => ['Close', closeSetup],
  },
};

function renderSetup() {
  const body = document.getElementById('setup-body');
  const foot = document.getElementById('setup-foot');
  const s = setupModal.data;
  const focusKey = document.activeElement?.closest?.('[data-focus]')?.dataset.focus;
  const mode = SETUP_MODES[setupModal.mode];
  document.getElementById('setup-title').textContent = mode.title;
  document.getElementById('setup-sub').textContent = mode.sub;
  if (!s) {
    body.replaceChildren(el('div', 'set-help', setupModal.error ?? 'Loading…'));
    foot.replaceChildren();
    return;
  }
  const steps = setupSteps(s);
  const needed = neededSteps(steps);
  const doneCount = needed.filter((st) => st.done).length;
  const current = needed.find((st) => !st.done);
  const meter = el('div', 'setup-meter');
  const lead = el('span', 'setup-lead');
  lead.append(el('b', '', `${doneCount} of ${needed.length}`), ' done');
  const bar = el('div', 'setup-progress');
  const fill = el('i', '');
  fill.style.width = `${(doneCount / needed.length) * 100}%`;
  bar.append(fill);
  meter.append(lead, bar);
  const list = el('ol', 'setup-steps');
  steps.forEach((st) => {
    const view = SETUP_STEP_VIEWS[st.id](st, s);
    const li = el('li', `setup-step${st.done ? ' done' : ''}${st === current ? ' current' : ''}`);
    const title = el('span', 'setup-title', view.title);
    if (view.tag) title.append(el('span', 'setup-tag', view.tag));
    const mark = st.optional ? '–' : String(needed.indexOf(st) + 1);
    li.append(el('span', 'setup-mark', st.done ? '✓' : mark), title, view.action ?? el('span', ''));
    li.append(el('span', 'setup-desc', view.desc));
    if (view.extra) li.append(view.extra);
    if (setupModal.output?.step === st.id) li.append(el('pre', 'setup-out', setupModal.output.text));
    list.append(li);
  });
  body.replaceChildren(meter, list);

  const status = setupModal.error ? el('span', 'set-error', setupModal.error) : el('span', 'set-keys', mode.status);
  const allDone = doneCount === needed.length;
  const [endText, onEnd] = mode.end(allDone);
  const end = el('button', allDone ? 'primary' : '', endText);
  end.type = 'button';
  end.dataset.focus = 'end';
  end.addEventListener('click', () => onEnd());
  foot.replaceChildren(status, end);

  if (focusKey) focusSetup(focusKey);
}

function focusSetup(key) {
  const target = document.querySelector(`#setup [data-focus="${CSS.escape(key)}"]:not(:disabled)`);
  const focusable = target?.querySelector('[aria-checked="true"]:not(:disabled)') ?? target;
  (focusable ?? document.querySelector('#setup .setup-box')).focus();
}

function bindSetup() {
  const overlay = document.getElementById('setup');
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) closeSetup();
  });
  overlay.addEventListener('keydown', moveInGroup);
  matchMedia('(display-mode: standalone)').addEventListener('change', () => setupModal.open && renderSetup());
}

function moveInGroup(e) {
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[e.key];
  const group = step && e.target.closest('[role="radiogroup"], [role="tablist"]');
  if (!group || (group.getAttribute('role') === 'tablist') !== (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return;
  e.preventDefault();
  const items = [...group.querySelectorAll('[role="radio"]:not(:disabled), [role="tab"]')];
  items[items.indexOf(e.target) + step]?.click();
}

function bindSettings() {
  const overlay = document.getElementById('settings');
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) closeSettings();
  });
  overlay.addEventListener('keydown', moveInGroup);
}

function renderPalette() {
  const list = document.getElementById('palette-list');
  const { spec, typed } = paletteView();
  const q = typed.toLowerCase();
  const rows = spec.rows(typed, q);
  palette.rows = rows;
  // sel is null until the first render that has rows: the cached list may be empty until load() lands.
  if (palette.sel === null && rows.length > 0) palette.sel = spec.initialSel?.(rows) ?? 0;
  palette.sel = Math.min(palette.sel, Math.max(0, rows.length - 1));
  const about = document.getElementById('palette-for');
  about.textContent = spec.about ?? '';
  about.title = spec.aboutTitle ?? '';
  renderRestartLine();
  if (palette.addonStep) return;
  spec.preview?.(rows[palette.sel]);
  drawPaletteHint();
  if (rows.length === 0) {
    list.replaceChildren(el('li', 'palette-empty', spec.empty));
    return;
  }
  const note = spec.note?.();
  list.replaceChildren(
    ...rows.flatMap((row, i) => {
      const li = el(
        'li',
        `palette-row${row.kind === 'literal' ? ' literal' : ''}${i === palette.sel ? ' selected' : ''}`,
      );
      li.dataset.idx = String(i);
      if (row.kind === 'literal') li.textContent = `${spec.literalLabel} -- ${row.path}`;
      else spec.fillRow(li, row, q);
      const head = spec.head?.(row, rows[i - 1]);
      return head ? [el('li', 'palette-head', head), li] : [li];
    }),
    ...(note ? [el('li', 'palette-empty', note)] : []),
  );
  list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}

// What the user installed or removed from the `+` list since the hub started. The hub counts it, so a reload keeps it.
function renderRestartLine() {
  const n = addonView() && !palette.addonsOnly ? (palette.addons?.restart.length ?? 0) : 0;
  document.getElementById('palette-restart').hidden = n === 0;
  document.getElementById('palette-restart-text').textContent =
    n === 1 ? 'One change waits for a hub restart.' : `${n} changes wait for a hub restart.`;
}

// textContent throughout — paths are user data and the hub has no escaping helper.
function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function plainButton(text, focusKey, run) {
  const b = el('button', '', text);
  b.type = 'button';
  b.dataset.focus = focusKey;
  b.addEventListener('click', run);
  return b;
}

function togglePalette(mode) {
  // Same shortcut again closes; the other shortcut swaps the open palette to its mode.
  if (palette.open && palette.mode === mode) dismissPalette();
  else openPalette(mode);
}

function openPalette(mode, query, addonsOnly) {
  showPalette(mode, query, addonsOnly);
  loadPalette();
}

function showPalette(mode, query = '', addonsOnly = false) {
  const input = document.getElementById('palette-input');
  const spec = PALETTE_MODES[mode];
  if (palette.open) paletteView().spec.leave?.();
  palette.open = true;
  palette.mode = mode;
  palette.query = query;
  palette.sel = null;
  palette.confirmOp = null;
  palette.message = null;
  palette.addonStep = null;
  palette.pending = null;
  palette.back = null;
  palette.addonsOnly = addonsOnly;
  input.value = query;
  input.placeholder = spec.placeholder;
  document.querySelector('#palette .palette-box').setAttribute('aria-label', spec.label);
  showOverlay('palette', closePalette, escapePalette);
  renderPalette();
  input.focus();
}

function loadPalette() {
  const { mode } = palette;
  // Stale-while-revalidate: the cached list renders instantly, recency refreshes when this lands.
  Promise.resolve(paletteView().spec.load?.())
    .then(() => {
      if (!palette.open || palette.mode !== mode) return;
      renderPalette();
    })
    .catch((err) => {
      if (err.status === 401) showErrorToast('Could not load the list', err);
      else console.warn(`${mode} list unavailable:`, err.message);
    });
}

function closePalette() {
  paletteView().spec.leave?.();
  palette.open = false;
  palette.addonStep = null;
  palette.back = null;
  hideOverlay('palette');
}

// The user leaves the palette, and `back` opens what it came from. Another overlay that takes its place calls closePalette.
function dismissPalette() {
  const { back } = palette;
  closePalette();
  back?.();
}

// The palette and the settings modal: one is open at a time, and Escape closes it.
let openOverlay = null;

function showOverlay(id, close, back = close) {
  if (openOverlay && openOverlay.id !== id) openOverlay.close();
  openOverlay = { id, close, back };
  document.getElementById(id).hidden = false;
  // Hub keys usually arrive forwarded from a focused iframe. Without inert the sub-app can keep
  // or take focus back, and then Escape is handled inside it — the overlay stays open and only the
  // sub-app's own focus visibly changes.
  setIframesInert(true);
}

function hideOverlay(id) {
  if (openOverlay?.id === id) openOverlay = null;
  document.getElementById(id).hidden = true;
  setIframesInert(false);
  iframes[activeApp]?.focus();
}

function setIframesInert(on) {
  for (const iframe of Object.values(iframes)) iframe.inert = on;
}

function movePaletteSel(delta) {
  const n = palette.rows.length;
  if (n === 0) return;
  selectPaletteRow((palette.sel + delta + n) % n);
}

function selectPaletteRow(i) {
  palette.sel = i;
  if (addonView()) clearPaletteAsk();
  renderPalette();
}

function clearPaletteAsk() {
  palette.message = null;
  palette.confirmOp = null;
}

function pagePaletteSel(dir) {
  const list = document.getElementById('palette-list');
  const rowHeight = list.querySelector('.palette-row')?.offsetHeight;
  if (!rowHeight) return;
  const page = Math.max(1, Math.floor(list.clientHeight / rowHeight) - 1);
  selectPaletteRow(Math.max(0, palette.sel + dir * page));
}

// `key` is a row key that takes Enter with a modifier, in a list that has it.
async function commitPalette(key) {
  const row = palette.rows[palette.sel];
  const { spec } = paletteView();
  if (row) await (spec.rowKeys?.[key] ?? spec.commit)(row);
}

async function commitProject(row) {
  // List rows broadcast verbatim: kanban handed us this exact string and matches it with strict
  // ===. Only a typed path needs normalizing.
  const absPath = row.kind === 'project' ? row.path : await resolveTypedPath(row.path);
  if (!absPath) return;
  closePalette();
  setProject(absPath, row.p?.worktrees);
}

// The header is encoded: fetch throws on a header value outside Latin-1.
function hubFetch(url, opts = {}) {
  const headers = { ...opts.headers };
  if (activeConfigDir) headers['X-Hub-Config-Dir'] = encodeURIComponent(activeConfigDir);
  if (windowPrevious) headers['X-Hub-Previous-Config-Dir'] = encodeURIComponent(windowPrevious);
  return fetch(url, { ...opts, headers });
}

async function sendJson(method, url, body) {
  const res = await hubFetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  // Another window removed this window's dir; the reload falls back to the global dir.
  if (res.status === 409 && data.code === 'unknown_config_dir') reloadHub();
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, data });
  return data;
}

// Disables the palette input for the duration of a request so Enter can't fire twice.
async function withPaletteBusy(fn) {
  const input = document.getElementById('palette-input');
  input.disabled = true;
  try {
    return await fn();
  } finally {
    input.disabled = false;
    if (palette.open) input.focus();
  }
}

async function commitConfigDir(row) {
  let target = row.path;
  if (row.kind === 'literal') {
    try {
      target = (await withPaletteBusy(() => sendJson('POST', '/api/config-dirs', { path: row.path }))).path;
    } catch (err) {
      showErrorToast('Could not add config dir', err);
      return;
    }
  }
  closePalette();
  // The server would no-op too, but the client would still reload every iframe.
  if (target === palette.configDirs.active) return;
  await switchConfigDir(() => sendJson('POST', '/api/config-dirs/activate', { path: target }));
}

// The previous dir, with no palette. With none (one dir only) it opens the palette to add one.
let swapping = false;
async function swapConfigDir() {
  if (swapping) return;
  swapping = true;
  openOverlay?.close();
  try {
    await switchConfigDir(() => sendJson('POST', '/api/config-dirs/swap'));
  } finally {
    swapping = false;
  }
}

async function switchConfigDir(request) {
  showLoading();
  try {
    const { apps: list, active, previous } = await request();
    setApps(list);
    // The palette renders from this cache before its refetch lands, and initialSel keys off it.
    palette.configDirs.previous = previous;
    palette.configDirs.active = active;
    const moved = active !== activeConfigDir;
    activeConfigDir = active;
    windowPrevious = previous;
    rememberWindowDir();
    if (moved) listenHubEvents();
    applyTitle(active);
    // Each iframe gets the new dir's color theme from its load handler; this repaints the palette.
    applyHubTheme();
    reloadIframes();
    const tab = storedTab() ?? activeApp;
    if (tab === activeApp) rememberTab();
    else switchTab(tab);
  } catch (err) {
    hideLoading();
    if (err.status === 409) openPalette('configDir');
    else showErrorToast('Could not switch config dir', err);
  }
}

// Returns the real on-disk path, or null when it can't be resolved (the palette stays open).
function resolveTypedPath(typed) {
  return withPaletteBusy(async () => {
    try {
      return (await sendJson('GET', `/api/resolve-path?path=${encodeURIComponent(typed)}`)).path;
    } catch (err) {
      console.warn('resolve-path failed:', err.message);
      return null;
    }
  });
}

function bindPalette() {
  const input = document.getElementById('palette-input');
  input.addEventListener('input', () => {
    const was = addonView();
    palette.query = input.value;
    palette.sel = 0;
    palette.addonStep = null;
    const is = addonView();
    if (was || is) clearPaletteAsk();
    renderPalette();
    if (was !== is) loadPalette();
  });
  document.getElementById('palette').addEventListener('keydown', (e) => {
    if (palette.addonStep && e.target !== input) onAddonStepKey(e);
  });
  // Bound to the input rather than the document: the palette always owns focus while open.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      // Else the document's Escape handler takes a second step back.
      e.stopPropagation();
      escapePalette();
    } else if (palette.addonStep) {
      onAddonStepKey(e);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      commitPalette(e.ctrlKey || e.metaKey ? 'every' : e.shiftKey ? 'project' : undefined);
    } else if (e.key === 'Delete' && paletteView().spec.rowKeys?.del && input.selectionStart === input.value.length) {
      e.preventDefault();
      const row = palette.rows[palette.sel];
      const { del, uninstall } = paletteView().spec.rowKeys;
      if (row) ((e.shiftKey && uninstall) || del)(row);
    } else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) {
      e.preventDefault();
      movePaletteSel(1);
    } else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) {
      e.preventDefault();
      movePaletteSel(-1);
    } else if (e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault();
      pagePaletteSel(e.key === 'PageDown' ? 1 : -1);
    } else if (
      e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      !e.metaKey &&
      ['c', 'd', 'r', 's'].includes(e.key.toLowerCase())
    ) {
      const run = paletteView().spec.rowKeys?.[e.key.toLowerCase()];
      // Ctrl+C with text selected in the input keeps the browser's copy.
      if (e.key.toLowerCase() === 'c' && (!run || input.selectionStart !== input.selectionEnd)) return;
      // Ctrl+D would otherwise bookmark the page in Chrome and Firefox.
      // Ctrl+R would otherwise reload the hub page, and Ctrl+S save it.
      e.preventDefault();
      const row = palette.rows[palette.sel];
      if (run && row && row.kind !== 'literal') run(row);
    }
  });
  document.getElementById('palette-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-row-key]');
    const li = e.target.closest('.palette-row');
    if (btn) {
      e.stopPropagation();
      if (addonView() && palette.sel !== Number(li.dataset.idx)) selectPaletteRow(Number(li.dataset.idx));
      paletteView().spec.rowKeys[btn.dataset.rowKey](palette.rows[Number(li.dataset.idx)]);
      document.getElementById('palette-input').focus();
      return;
    }
    if (!li || palette.addonStep) return;
    palette.sel = Number(li.dataset.idx);
    commitPalette(e.ctrlKey || e.metaKey ? 'ctrlClick' : undefined);
  });
  document
    .getElementById('palette-restart-btn')
    .addEventListener('click', () => restartHub('Press Restart hub again to restart.'));
  // Vimium eats Escape inside a text input and only blurs it, so the page never sees the key —
  // losing focus is the one signal left. Busy disables the input and Alt+Tab blurs the window;
  // neither is a dismissal.
  input.addEventListener('blur', (e) => {
    if (palette.addonStep && e.relatedTarget?.closest?.('#palette')) return;
    if (palette.open && !input.disabled && document.hasFocus()) dismissPalette();
  });
  document.getElementById('palette').addEventListener('mousedown', (e) => {
    if (e.target.id === 'palette') dismissPalette();
    if (e.target.tagName !== 'INPUT') e.preventDefault();
  });
}

function registerSW() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js');
  }
}

init();
