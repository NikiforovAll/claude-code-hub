'use strict';

// The launcher's `+` list: the registry's add-ons and the ones on the Kanban board of a config dir, with
// their state for one session. An install runs `ext install` in a child process (`install` in the options),
// and the caller names an add-on only by a ref: `ext:<id>` or `board:<entry id>`.

const fs = require('node:fs');
const { ID_RE } = require('./apps');
const { REGISTRY, listedTarget, parseGithub, readAddon } = require('./ext');
const { httpError: fail } = require('./http-error');
const { entryRoot } = require('./mods');

const REGISTRY_TTL_MS = 10 * 60_000;
const FAILED_READ_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 5000;
const SESSION_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// The placeholders that Kanban fills itself (cck lib/addons.js).
const BUILTINS = ['sessionId', 'cwd', 'project'];
const PLACES = ['rail', 'pane'];

const neededParams = (url) => [...new Set([...String(url).matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]))].filter((n) => !BUILTINS.includes(n));

const MAX_HINT = 200;

// What each needed value is, from `paramHints` of the manifest or `hints` of a registry item.
function hintsOf(hints, needs) {
  const known = needs.filter((n) => typeof hints?.[n] === 'string' && hints[n].trim());
  return Object.fromEntries(known.map((n) => [n, hints[n].trim().slice(0, MAX_HINT)]));
}

const text = (v) => (typeof v === 'string' ? v : null);
const placeOf = (p) => (PLACES.includes(p) ? p : null);

function fromManifest(m) {
  const needs = neededParams(m.url);
  return { name: text(m.title) ?? m.id, icon: text(m.icon), place: placeOf(m.place) ?? 'rail', needs, hints: hintsOf(m.paramHints, needs), url: text(m.url), run: text(m.run), tagline: text(m.listing?.tagline) };
}

/**
 * @param {object} o
 * @param {string} o.hubDir
 * @param {() => object} o.readConfig config.json as it is on disk
 * @param {(dir: string, method: string, path: string, body?: object) => Promise<object>} o.board a call to the
 *   Kanban of a config dir; rejects with an `httpError`
 * @param {(args: string[], where: {dir: string, scope: string}) => Promise<{ok: boolean, output: string}>} o.install
 * @param {string} [o.registry] URL or file
 */
function createAddonPicker({ hubDir, readConfig, board, install, registry = REGISTRY, rawBase = 'https://raw.githubusercontent.com', fetch = globalThis.fetch, now = Date.now }) {
  let cached = null;
  let asking = null;
  const manifests = new Map();

  const fresh = (hit) => hit && now() - hit.at < REGISTRY_TTL_MS;

  async function readJson(url) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      throw new Error(e.name === 'TimeoutError' ? `no answer in ${FETCH_TIMEOUT_MS / 1000} s` : (e.cause?.message ?? e.message));
    }
  }

  async function readRegistry() {
    const data = /^https?:/.test(registry) ? await readJson(registry) : JSON.parse(fs.readFileSync(registry, 'utf8'));
    if (!Array.isArray(data?.extensions)) throw new Error('it has no extensions list');
    return data.extensions.filter((e) => e?.kind === 'addon' && ID_RE.test(e.id ?? '') && typeof e.source === 'string');
  }

  function loadRegistry() {
    if (fresh(cached)) return cached.list;
    asking ??= readRegistry()
      .then((list) => {
        cached = { at: now(), list };
        return list;
      })
      .finally(() => {
        asking = null;
      });
    return asking;
  }

  const installedEntries = () => (readConfig().addons ?? []).filter((e) => ID_RE.test(e?.id ?? '') && typeof e.source === 'string');

  function readInstalled(entry) {
    try {
      return fromManifest(readAddon(entryRoot(entry, hubDir), entry.id).manifest);
    } catch {
      return null;
    }
  }

  function manifestUrl(listed) {
    const src = parseGithub(listedTarget(listed));
    return [rawBase, src.owner, src.repo, src.ref ?? 'HEAD', src.subdir, 'addon.json'].filter(Boolean).join('/');
  }

  // A failed read stays for a minute with no manifest, so the list does not ask for it on each open.
  function manifestRead(listed) {
    const hit = manifests.get(manifestUrl(listed));
    return hit && now() < hit.until ? hit : null;
  }

  async function manifestOf(listed) {
    const known = manifestRead(listed)?.manifest;
    if (known) return known;
    const url = manifestUrl(listed);
    let m;
    try {
      m = await readJson(url);
    } catch (e) {
      throw fail(502, `Cannot read what ${listed.id} runs (${url}): ${e.message}`);
    }
    if (m?.kind !== 'addon' || m.id !== listed.id || typeof m.url !== 'string') throw fail(502, `${url} is not the manifest of ${listed.id}`);
    const manifest = fromManifest(m);
    manifests.set(url, { until: now() + REGISTRY_TTL_MS, manifest });
    return manifest;
  }

  const boardRows = async (dir, session) => (await board(dir, 'GET', `/api/hub/addons${session ? `?session=${session}` : ''}`)).addons;

  // An entry that was added by its URL has no key, so its URL names the add-on, as in Kanban's own match.
  const findOnBoard = (rows, id, url) => rows.find((b) => b.key === id) ?? (url ? rows.find((b) => !b.key && b.url === url) : undefined);

  function row(ref, group, { entry, listed, manifest, onBoard, session }) {
    const state = onBoard?.global ? 'global' : onBoard?.here ? 'session' : 'none';
    // The installer keeps an add-on in every session or in single ones, not both.
    const everywhere = !!entry && entry.scope !== 'session';
    const needs = manifest?.needs ?? onBoard?.needs ?? (Array.isArray(listed?.needs) ? listed.needs : []);
    return {
      ref,
      group,
      name: manifest?.name ?? listed?.name ?? onBoard?.title ?? entry.id,
      icon: manifest?.icon ?? text(listed?.icon) ?? onBoard?.icon ?? null,
      tagline: text(listed?.tagline) ?? manifest?.tagline ?? null,
      place: onBoard?.place ?? manifest?.place ?? placeOf(listed?.place),
      needs,
      hints: manifest?.hints ?? hintsOf(listed?.hints ?? onBoard?.hints, needs),
      state,
      open: onBoard ? (onBoard.here ?? onBoard.global) : null,
      sessions: onBoard?.sessions ?? 0,
      canSession: !!session && state === 'none' && !everywhere,
    };
  }

  async function registryList(wait) {
    if (fresh(cached)) return { list: cached.list, state: 'ready' };
    const load = Promise.resolve().then(loadRegistry);
    if (!wait) {
      load.catch(() => {});
      return { list: cached?.list ?? [], state: 'pending' };
    }
    try {
      return { list: await load, state: 'ready' };
    } catch (e) {
      return { list: cached?.list ?? [], state: 'failed', error: `Cannot read the registry: ${e.message}` };
    }
  }

  /** @param {{dir: string, session?: string|null, wait?: boolean}} o `wait` waits for the registry; without it the list has what is in memory, and an old registry is asked again */
  async function list({ dir, session = null, wait = false }) {
    if (session && !SESSION_RE.test(session)) throw fail(400, 'Not a session id');
    const [onBoard, reg] = await Promise.all([boardRows(dir, session), registryList(wait)]);
    const entries = installedEntries();
    // A registry built before its items had a url: read the manifests, but only when an entry with no key can be one of them.
    const unknown = onBoard.some((b) => !b.key)
      ? reg.list.filter((l) => !text(l.url) && !entries.some((e) => e.id === l.id) && !manifestRead(l))
      : [];
    const failed = (l) => manifests.set(manifestUrl(l), { until: now() + FAILED_READ_TTL_MS, manifest: null });
    if (wait) await Promise.all(unknown.map((l) => manifestOf(l).catch(() => failed(l))));
    const state = !wait && unknown.length ? 'pending' : reg.state;
    const used = new Set();
    const ids = new Set([...reg.list, ...entries].map((e) => e.id));
    const rows = [...ids].map((id) => {
      const listed = reg.list.find((l) => l.id === id);
      const entry = entries.find((e) => e.id === id);
      const manifest = entry && readInstalled(entry);
      const url = manifest?.url ?? text(listed?.url) ?? (listed && manifestRead(listed)?.manifest?.url);
      const found = findOnBoard(onBoard, id, url);
      used.add(found);
      return row(`ext:${id}`, listed ? 'registry' : 'installed', { entry, listed, manifest, onBoard: found, session });
    });
    for (const b of onBoard) if (!used.has(b)) rows.push(row(`board:${b.id}`, 'sessions', { onBoard: b, session }));
    return { addons: rows, registry: state, ...(reg.error && { registryError: reg.error }) };
  }

  async function findExt(id) {
    const entry = installedEntries().find((e) => e.id === id);
    if (entry) {
      const manifest = readInstalled(entry);
      if (!manifest) throw fail(409, `Cannot read the addon.json of ${id}`);
      return { entry, manifest, source: entry.source === 'local' ? entry.path : entry.source };
    }
    let listed;
    try {
      listed = (await loadRegistry()).find((l) => l.id === id);
    } catch (e) {
      throw fail(502, `Cannot read the registry: ${e.message}`);
    }
    if (!listed) throw fail(404, `The registry has no add-on "${id}"`);
    return { manifest: await manifestOf(listed), source: listed.source };
  }

  /**
   * Adds an add-on to a session or to every session. Rejects with 409 `{code: 'confirm', ask, …}` until
   * `confirm` names each question that applies.
   */
  async function add({ dir, ref, scope, session, confirm = [], params = {} }) {
    const [, kind, id] = /^(ext|board):([\w-]+)$/.exec(ref ?? '') ?? [];
    if (!kind) throw fail(400, 'Not an add-on of the list');
    if (scope !== 'session' && scope !== 'global') throw fail(400, 'scope is session or global');
    if (session && !SESSION_RE.test(session)) throw fail(400, 'Not a session id');
    if (scope === 'session' && !session) throw fail(400, 'No session is open');
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw fail(400, 'params is an object');

    const rows = await boardRows(dir, session);
    const ext = kind === 'ext' ? await findExt(id) : null;
    const onBoard = ext ? findOnBoard(rows, id, ext.manifest.url) : rows.find((b) => b.id === id);
    if (!ext && !onBoard) throw fail(404, 'The add-on is no longer on the board');
    const entry = ext?.entry;
    const { name, place, needs, hints, state, canSession } = row(ref, null, { entry, manifest: ext?.manifest, onBoard, session });
    if (state === 'global') throw fail(409, `${name} is already in every session`);
    if (scope === 'session' && state === 'session') throw fail(409, `${name} is already in this session`);
    if (scope === 'session' && !canSession) throw fail(409, `${name} is installed for every session, so it cannot go to a single one`);
    const moves = scope === 'global' ? (onBoard?.sessions ?? 0) : 0;
    const first = !!ext && !entry;
    const missing = needs.some((n) => !text(params[n])?.trim());
    // By name, so an answer to one question does not count for another.
    const ask = [first && 'first', missing && 'values', moves > 0 && 'move'].filter(Boolean);
    const seen = Array.isArray(confirm) ? confirm : [];
    if (missing || ask.some((q) => !seen.includes(q))) {
      const shown = { ask, needs, hints, sessions: moves, place, ...(first && { run: ext.manifest.run, source: ext.source }) };
      throw fail(409, `${name} needs a confirm`, { code: 'confirm', ...shown });
    }

    const values = Object.fromEntries(needs.map((n) => [n, params[n].trim()]));
    const fromSessions = scope === 'global' && (moves > 0 || entry?.scope === 'session');
    if (!ext) {
      const { addon } = await board(dir, 'POST', `/api/hub/addons/${id}/copy`, { scope: scope === 'global' ? 'global' : session, params: values, fromSessions });
      return { addon: addon.id };
    }
    const flags = scope === 'session' ? ['--scope', 'session', '--session', session] : ['--dir', dir, ...(fromSessions ? ['--from-sessions'] : [])];
    const given = Object.entries(values).map(([k, v]) => `--param=${k}=${v}`);
    const r = await install(['ext', 'install', id, '--yes', ...flags, ...given], { dir, scope });
    if (!r.ok) throw fail(500, r.output || `ext install ${id} failed`);
    const added = (await boardRows(dir, session)).find((b) => b.key === id);
    return { addon: added?.here ?? added?.global ?? null };
  }

  // Off one session. An add-on of every session is not the picker's to remove.
  async function remove({ dir, session, id }) {
    if (!SESSION_RE.test(session ?? '') || !/^[\w-]+$/.test(id ?? '')) throw fail(400, 'Not an add-on of a session');
    if (!(await boardRows(dir, session)).some((b) => b.here === id)) throw fail(409, 'This session has no add-on of its own with that id');
    await board(dir, 'DELETE', `/api/addons/${id}?session=${session}`);
    return {};
  }

  return { list, add, remove };
}

module.exports = { createAddonPicker, fromManifest, neededParams };
