'use strict';

// The launcher's `+` list: the add-ons of the registry and the registered folders, and the ones on the Kanban board of a config dir, with
// their state for one session. An install runs `ext install` in a child process (ext-catalog.js), and the
// caller names an add-on only by a ref: `ext:<id>` or `board:<entry id>`.

const path = require('node:path');
const { fromManifest, iconOf, placeOf, settingsOf, text } = require('./addon-manifest');
const { ID_RE } = require('./apps');
const { hasPlugin, listedTarget, parseGithub, pluginInfo, readAddon } = require('./ext');
const { TTL_MS } = require('./ext-catalog');
const { httpError: fail } = require('./http-error');
const { entryRoot } = require('./mods');
const { SCOPES, allowsScope, settingValueError } = require('./settings-schema');

const FAILED_READ_TTL_MS = 60_000;
const SESSION_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isAddon = (kind) => kind === 'addon';

// `manifest` comes from `fromManifest`, which has checked its icon.
function firstIcon(manifest, ...others) {
  if (manifest?.iconSvg) return { icon: null, iconSvg: manifest.iconSvg };
  if (manifest?.icon) return { icon: manifest.icon };
  return others.map((from) => iconOf(from ?? {})).find((look) => look.iconSvg || look.icon) ?? { icon: null };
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
      const root = entryRoot(entry, hubDir);
      return fromManifest(readAddon(root, entry.id).manifest, root);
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
    if (listed.local) return null;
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

  // `project` is the folder of the session's project: null when it is not known, undefined from a Kanban that has no project scope.
  const boardList = (dir, session) => board(dir, 'GET', `/api/hub/addons${session ? `?session=${session}` : ''}`);

  // An entry that was added by its URL has no key, so its URL names the add-on, as in Kanban's own match.
  const findOnBoard = (rows, id, url) => rows.find((b) => b.key === id) ?? (url ? rows.find((b) => !b.key && b.url === url) : undefined);

  function row(ref, group, { entry, listed, manifest, onBoard, session, project }) {
    const state = onBoard?.global ? 'global' : onBoard?.project ? 'project' : onBoard?.here ? 'session' : 'none';
    // The installer keeps an add-on in every session, or in single ones and projects, not both.
    const everywhere = !!entry && entry.scope !== 'session';
    return {
      ref,
      group,
      ...(listed?.local && { local: true }),
      name: manifest?.name ?? listed?.name ?? onBoard?.title ?? entry.id,
      ...firstIcon(manifest, listed, onBoard),
      tagline: text(listed?.tagline) ?? manifest?.tagline ?? text(onBoard?.tagline),
      place: onBoard?.place ?? manifest?.place ?? placeOf(listed?.place),
      // The board knows which required settings have a value already.
      needs: onBoard?.needs ?? (manifest?.settings ?? settingsOf(listed ?? {})).filter((s) => s.required),
      skills: !!(manifest ?? listed)?.plugin,
      state,
      installed: !!entry,
      open: onBoard ? (onBoard.here ?? onBoard.project ?? onBoard.global) : null,
      // The entry that `state` tells of. A session can have its own one beside it.
      shared: onBoard?.global ?? onBoard?.project ?? null,
      sessions: onBoard?.sessions ?? 0,
      projects: onBoard?.projects ?? [],
      canSession: !!session && state === 'none' && !everywhere,
      canProject: !!project && (state === 'none' || state === 'session') && !everywhere,
    };
  }

  /** @param {{dir: string, session?: string|null, wait?: boolean, found?: Promise<object>}} o `found` is the catalog's list for the same `wait` */
  async function list({ dir, session = null, wait = false, found = catalog.list(wait) }) {
    if (session && !SESSION_RE.test(session)) throw fail(400, 'Not a session id');
    const [{ addons: onBoard, project }, all] = await Promise.all([boardList(dir, session), found]);
    const reg = { ...all, list: all.list.filter((l) => isAddon(l.kind)) };
    const entries = installedEntries();
    // A registry built before its items had a url: read the manifests, but only when an entry with no key can be one of them.
    const unknown = onBoard.some((b) => !b.key)
      ? reg.list.filter((l) => !l.local && !text(l.url) && !entries.some((e) => e.id === l.id) && !manifestRead(l))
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
      return row(`ext:${id}`, listed ? 'registry' : 'installed', { entry, listed, manifest, onBoard: found, session, project });
    });
    for (const b of onBoard) if (!used.has(b)) rows.push(row(`board:${b.id}`, 'sessions', { onBoard: b, session, project }));
    return { addons: rows, ...(session && project !== undefined && { project: project && { path: project, name: path.basename(project) || project } }), registry: state, ...(reg.error && { registryError: reg.error }) };
  }

  async function findExt(id, dir) {
    const entry = installedEntries().find((e) => e.id === id);
    if (entry) {
      let ext;
      try {
        ext = readAddon(entryRoot(entry, hubDir), entry.id);
      } catch (e) {
        throw fail(409, `Cannot read ${id}: ${e.message}`);
      }
      return { entry, manifest: fromManifest(ext.manifest), plugin: pluginInfo(ext.plugin) };
    }
    const listed = await catalog.find(id, isAddon);
    const { about, shown } = await catalog.preview(listed, dir);
    if (about.kind !== 'addon') throw fail(502, `${about.source} is not a dock add-on`);
    return { manifest: fromManifest(about.manifest), plugin: about.plugin ?? null, source: about.source, listed, about, shown };
  }

  /**
   * Adds an add-on to a session, to its project or to every session. `project` is the folder that the user saw. Rejects with 409 `{code: 'confirm', ask, …}` until
   * `confirm` names each question that applies, and `shown` comes back for a first install.
   */
  async function add({ dir, ref, scope, session, project: seenProject, confirm = [], shown, set = {} }) {
    const [, kind, id] = /^(ext|board):([\w-]+)$/.exec(ref ?? '') ?? [];
    if (!kind) throw fail(400, 'Not an add-on of the list');
    if (!SCOPES.includes(scope)) throw fail(400, 'scope is session, project or global');
    if (session && !SESSION_RE.test(session)) throw fail(400, 'Not a session id');
    if (scope !== 'global' && !session) throw fail(400, 'No session is open');
    if (!set || typeof set !== 'object' || Array.isArray(set)) throw fail(400, 'set is an object');

    const { addons: rows, project } = await boardList(dir, session);
    if (scope === 'project') {
      if (project === undefined) throw fail(501, 'This Kanban cannot add to a project. Update it, then restart the hub');
      if (!project) throw fail(409, 'The project of this session is not known');
      if (seenProject !== project) throw fail(409, `The project of this session is ${project} now. Open the list again`);
    }
    const ext = kind === 'ext' ? await findExt(id, dir) : null;
    const onBoard = ext ? findOnBoard(rows, id, ext.manifest.url) : rows.find((b) => b.id === id);
    if (!ext && !onBoard) throw fail(404, 'The add-on is no longer on the board');
    const entry = ext?.entry;
    const { name, place, needs: required, state, canSession, canProject } = row(ref, null, { entry, manifest: ext?.manifest, onBoard, session, project });
    const needs = required.filter((s) => allowsScope(s, scope) && (!s.missing || s.missing.includes(scope)));
    if (state === 'global') throw fail(409, `${name} is already in every session`);
    if (scope !== 'global' && state === 'project') throw fail(409, `${name} is already in every session of the project ${project}`);
    if (scope === 'session' && state === 'session') throw fail(409, `${name} is already in this session`);
    if (scope === 'session' ? !canSession : scope === 'project' && !canProject) throw fail(409, `${name} is installed for every session, so it cannot go to a single one or a project`);
    const sessions = { session: 0, project: onBoard?.projectSessions, global: onBoard?.sessions }[scope] ?? 0;
    const projects = scope === 'global' ? (onBoard?.projects ?? []) : [];
    const moves = sessions > 0 || projects.length > 0;
    const first = !!ext && !entry;
    // The plugin goes in a whole config dir, so one that this dir does not have is asked about here too.
    const newPlugin = !!entry && !!ext.plugin && !hasPlugin(dir, ext.plugin.id);
    const values = Object.fromEntries(needs.map((s) => [s.key, text(set[s.key])?.trim() ?? '']));
    const wrong = needs.map((s) => [s.label, settingValueError(s, values[s.key])]).find(([, why]) => why);
    const missing = !!wrong || Object.values(values).includes('');
    // By name, so an answer to one question does not count for another.
    const ask = [first && 'first', newPlugin && 'plugin', missing && 'values', moves && 'move'].filter(Boolean);
    const seen = Array.isArray(confirm) ? confirm : [];
    // A confirm of a first install counts only for the commit that its user saw.
    if (missing || ask.some((q) => !seen.includes(q)) || (first && shown !== ext.shown)) {
      const questions = { ask, needs, ...(wrong && { problem: wrong.join(' ') }), sessions, projects, place, ...((first || newPlugin) && { plugin: ext.plugin }), ...(first && { run: ext.manifest.run, source: ext.source, shown: ext.shown }) };
      throw fail(409, `${name} needs a confirm`, { code: 'confirm', ...questions });
    }

    const fromSessions = moves || (scope === 'global' && entry?.scope === 'session');
    if (!ext) {
      const { addon } = await board(dir, 'POST', `/api/hub/addons/${id}/copy`, { scope: { global: 'global', session, project: { project } }[scope], set: values, fromSessions });
      return { addon: addon.id };
    }
    const where = { session: ['--scope', 'session', '--session', session], project: ['--scope', 'project', '--session', session], global: ['--dir', dir] };
    const flags = [...where[scope], ...(fromSessions ? ['--from-sessions'] : [])];
    const given = Object.entries(values).map(([k, v]) => `--set=${k}=${v}`);
    await catalog.install(ext.listed ?? { id }, ext.about, [...flags, ...given], { dir, scope });
    const added = (await boardList(dir, session)).addons.find((b) => b.key === id);
    return { addon: added?.here ?? added?.project ?? added?.global ?? null };
  }

  // Off one session at once. Off a project or every session needs `confirm`, because the other sessions lose it too.
  async function remove({ dir, session = null, id, confirm = false }) {
    if ((session && !SESSION_RE.test(session)) || !/^[\w-]+$/.test(id ?? '')) throw fail(400, 'Not an add-on of the list');
    const { addons: rows, project } = await boardList(dir, session);
    if (session && rows.some((b) => b.here === id)) {
      await board(dir, 'DELETE', `/api/addons/${id}?session=${session}`);
      return {};
    }
    const shared = rows.find((b) => b.global === id || b.project === id);
    if (!shared) throw fail(409, 'This session has no add-on of its own with that id');
    const ofProject = shared.global !== id;
    if (!confirm) {
      const stays = installedEntries().some((e) => e.id === shared.key) || (ofProject && (shared.sessions > 0 || shared.projects.length > 1));
      throw fail(409, `${shared.title} goes from every session`, { code: 'confirm', ask: ['off'], stays, ...(ofProject && { project }) });
    }
    await board(dir, 'DELETE', `/api/addons/${id}${ofProject ? `?session=${session}` : ''}`);
    return {};
  }

  /** How many sessions and which projects have the installed add-on, and whether every session has it. */
  async function usage(dir, id) {
    const onBoard = (await boardList(dir, null)).addons.find((b) => b.key === id);
    return { every: !!onBoard?.global, sessions: onBoard?.sessions ?? 0, projects: onBoard?.projects ?? [] };
  }

  return { list, add, remove, usage };
}

module.exports = { createAddonPicker };
