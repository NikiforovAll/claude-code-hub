'use strict';

// The launcher's `+` list: the registry's add-ons and the ones on the Kanban board of a config dir, with
// their state for one session. An install runs `ext install` in a child process (ext-catalog.js), and the
// caller names an add-on only by a ref: `ext:<id>` or `board:<entry id>`.

const { ID_RE } = require('./apps');
const { listedTarget, parseGithub, readAddon } = require('./ext');
const { TTL_MS } = require('./ext-catalog');
const { httpError: fail } = require('./http-error');
const { entryRoot } = require('./mods');

const FAILED_READ_TTL_MS = 60_000;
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
const isAddon = (kind) => kind === 'addon';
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
 * @param {ReturnType<import('./ext-catalog').createExtCatalog>} o.catalog
 */
function createAddonPicker({ hubDir, readConfig, board, catalog, rawBase = 'https://raw.githubusercontent.com', now = Date.now }) {
  const manifests = new Map();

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
      m = await catalog.readJson(url);
    } catch (e) {
      throw fail(502, `Cannot read what ${listed.id} runs (${url}): ${e.message}`);
    }
    if (m?.kind !== 'addon' || m.id !== listed.id || typeof m.url !== 'string') throw fail(502, `${url} is not the manifest of ${listed.id}`);
    const manifest = fromManifest(m);
    manifests.set(url, { until: now() + TTL_MS, manifest });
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
      installed: !!entry,
      open: onBoard ? (onBoard.here ?? onBoard.global) : null,
      sessions: onBoard?.sessions ?? 0,
      canSession: !!session && state === 'none' && !everywhere,
    };
  }

  /** @param {{dir: string, session?: string|null, wait?: boolean, found?: Promise<object>}} o `found` is the catalog's list for the same `wait` */
  async function list({ dir, session = null, wait = false, found = catalog.list(wait) }) {
    if (session && !SESSION_RE.test(session)) throw fail(400, 'Not a session id');
    const [onBoard, all] = await Promise.all([boardRows(dir, session), found]);
    const reg = { ...all, list: all.list.filter((l) => isAddon(l.kind)) };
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

  async function findExt(id, dir) {
    const entry = installedEntries().find((e) => e.id === id);
    if (entry) {
      const manifest = readInstalled(entry);
      if (!manifest) throw fail(409, `Cannot read the addon.json of ${id}`);
      return { entry, manifest };
    }
    await catalog.find(id, isAddon);
    const { about, shown } = await catalog.preview(id, dir);
    if (about.kind !== 'addon') throw fail(502, `${about.source} is not a dock add-on`);
    return { manifest: fromManifest(about.manifest), source: about.source, about, shown };
  }

  /**
   * Adds an add-on to a session or to every session. Rejects with 409 `{code: 'confirm', ask, …}` until
   * `confirm` names each question that applies, and `shown` comes back for a first install.
   */
  async function add({ dir, ref, scope, session, confirm = [], shown, params = {} }) {
    const [, kind, id] = /^(ext|board):([\w-]+)$/.exec(ref ?? '') ?? [];
    if (!kind) throw fail(400, 'Not an add-on of the list');
    if (scope !== 'session' && scope !== 'global') throw fail(400, 'scope is session or global');
    if (session && !SESSION_RE.test(session)) throw fail(400, 'Not a session id');
    if (scope === 'session' && !session) throw fail(400, 'No session is open');
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw fail(400, 'params is an object');

    const rows = await boardRows(dir, session);
    const ext = kind === 'ext' ? await findExt(id, dir) : null;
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
    // A confirm of a first install counts only for the commit that its user saw.
    if (missing || ask.some((q) => !seen.includes(q)) || (first && shown !== ext.shown)) {
      const questions = { ask, needs, hints, sessions: moves, place, ...(first && { run: ext.manifest.run, source: ext.source, shown: ext.shown }) };
      throw fail(409, `${name} needs a confirm`, { code: 'confirm', ...questions });
    }

    const values = Object.fromEntries(needs.map((n) => [n, params[n].trim()]));
    const fromSessions = scope === 'global' && (moves > 0 || entry?.scope === 'session');
    if (!ext) {
      const { addon } = await board(dir, 'POST', `/api/hub/addons/${id}/copy`, { scope: scope === 'global' ? 'global' : session, params: values, fromSessions });
      return { addon: addon.id };
    }
    const flags = scope === 'session' ? ['--scope', 'session', '--session', session] : ['--dir', dir, ...(fromSessions ? ['--from-sessions'] : [])];
    const given = Object.entries(values).map(([k, v]) => `--param=${k}=${v}`);
    await catalog.install(id, ext.about, [...flags, ...given], { dir, scope });
    const added = (await boardRows(dir, session)).find((b) => b.key === id);
    return { addon: added?.here ?? added?.global ?? null };
  }

  // Off one session at once. Off every session needs `confirm`, because the other sessions lose it too.
  async function remove({ dir, session = null, id, confirm = false }) {
    if ((session && !SESSION_RE.test(session)) || !/^[\w-]+$/.test(id ?? '')) throw fail(400, 'Not an add-on of the list');
    const rows = await boardRows(dir, session);
    if (session && rows.some((b) => b.here === id)) {
      await board(dir, 'DELETE', `/api/addons/${id}?session=${session}`);
      return {};
    }
    const everywhere = rows.find((b) => b.global === id);
    if (!everywhere) throw fail(409, 'This session has no add-on of its own with that id');
    if (!confirm) {
      const stays = installedEntries().some((e) => e.id === everywhere.key);
      throw fail(409, `${everywhere.title} goes from every session`, { code: 'confirm', ask: ['off'], stays });
    }
    await board(dir, 'DELETE', `/api/addons/${id}`);
    return {};
  }

  /** How many sessions have the installed add-on, and whether every session has it. */
  async function usage(dir, id) {
    const onBoard = (await boardRows(dir, null)).find((b) => b.key === id);
    return { every: !!onBoard?.global, sessions: onBoard?.sessions ?? 0 };
  }

  return { list, add, remove, usage };
}

module.exports = { createAddonPicker, fromManifest, neededParams };
