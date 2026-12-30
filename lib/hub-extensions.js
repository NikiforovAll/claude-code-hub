'use strict';

// The "For the hub" rows of the launcher's `+` list: apps, mods, themes, features and the skills of the
// built-in tools, with install and removal. It also removes an installed dock add-on for good. The hub reads
// its apps, mods and features once at start, so a change to them waits for a restart: `restart` in the list
// names what config.json has and the running hub does not, or the other way round. A mod that brings only
// skills is not in it, because the hub loads nothing of it.

const fs = require('node:fs');
const { ID_RE, isBuiltIn } = require('./apps');
const { FEATURES, entryDirs, extEntries, installedExtension, readFeature } = require('./ext');
const { httpError: fail } = require('./http-error');

const HUB_KINDS = ['app', 'mod', 'feature', 'skill'];
const isHubKind = (kind) => HUB_KINDS.includes(kind);
const text = (v) => (typeof v === 'string' && v ? v : null);

const entriesOf = (config, lists) => lists.flatMap((l) => (Array.isArray(config[l]) ? config[l] : [])).filter((e) => typeof e?.id === 'string' && !isBuiltIn(e.id));
const isOn = (config, feature) => Object.keys(feature.config).every((k) => config[k]?.enabled === true);

function shippedFeatures(dir) {
  return fs.readdirSync(dir).flatMap((id) => {
    try {
      return readFeature(id, dir) ?? [];
    } catch {
      return [];
    }
  });
}

// Extension id → what a hub that starts with this config loads for it. An entry that is off loads nothing.
function loadedBy(config, features, modsOff) {
  const entries = entriesOf(config, modsOff ? ['apps'] : ['apps', 'mods']).filter((e) => e.enabled !== false);
  return new Map([
    ...entries.map((e) => [e.id, [e.source, e.path, e.sha].join('\n')]),
    ...features.filter((f) => isOn(config, f)).map((f) => [f.id, 'on']),
  ]);
}

/**
 * @param {object} o
 * @param {string} o.hubDir
 * @param {() => object} o.readConfig config.json as it is on disk
 * @param {object} o.started the config that the running hub loaded
 * @param {boolean} o.modsOff the running hub loads no mod
 * @param {Set<string>} [o.idleMods] ids of the mods that the running hub found but loads nothing of
 * @param {ReturnType<import('./ext-catalog').createExtCatalog>} o.catalog
 * @param {(args: string[], where: {dir: string, scope: string}) => Promise<{ok: boolean, output: string}>} o.run a hub command in a child process
 * @param {(dir: string) => (id: string) => string|null} o.toolPlugins reads a config dir once, then gives the state of a built-in tool's plugin; null when the tool is off or has none
 * @param {(dir: string, id: string) => Promise<{every: boolean, sessions: number, projects: string[]}>} o.addonUsage
 * @param {(id: string) => Promise<void>} o.stopApp stops an app in every config dir, and keeps it stopped
 * @param {(id: string) => Promise<void>} o.startApp undoes `stopApp`
 */
function createHubExtensions({ hubDir, readConfig, started, modsOff, idleMods = new Set(), catalog, run, toolPlugins, addonUsage, stopApp, startApp, features: featuresDir = FEATURES }) {
  function restartList(config, features) {
    const [then, next] = [loadedBy(started, features, modsOff), loadedBy(config, features, modsOff)];
    const isMod = (c, id) => Array.isArray(c.mods) && c.mods.some((e) => e?.id === id);
    const wasLoaded = (id) => then.has(id) && !(isMod(started, id) && idleMods.has(id));
    // Reads a manifest, so it runs only for what changed since the start.
    const willLoad = (id) => next.has(id) && !(isMod(config, id) && installedExtension(config, hubDir, id)?.onlyPlugin);
    return [...new Set([...then.keys(), ...next.keys()])].filter((id) => then.get(id) !== next.get(id) && (wasLoaded(id) || willLoad(id)));
  }

  function hubRow(id, { listed, config, features, toolState }) {
    const base = {
      ref: `hub:${id}`,
      id,
      group: 'hub',
      ...(listed?.local && { local: true }),
      name: text(listed?.name) ?? id,
      tagline: text(listed?.tagline),
      kind: listed?.kind,
      theme: listed?.theme === true,
      changesUi: Array.isArray(listed?.mod) && listed.mod.length > 0,
      skills: !!text(listed?.plugin),
    };
    if (listed?.kind === 'skill') {
      const state = toolState(id);
      const installed = !!state && state !== 'missing';
      return { ...base, installed, removable: installed };
    }
    const feature = features.find((f) => f.id === id);
    if (feature) {
      const on = isOn(config, feature);
      return { ...base, name: feature.title ?? id, tagline: base.tagline ?? text(feature.listing?.tagline), kind: 'feature', installed: on, removable: on };
    }
    const own = installedExtension(config, hubDir, id);
    const entry = own?.entry ?? entriesOf(config, ['apps', 'mods']).find((e) => e.id === id);
    if (!own) return { ...base, installed: !!entry, off: entry?.enabled === false, removable: false };
    return {
      ...base,
      name: own.name,
      tagline: base.tagline ?? own.tagline,
      kind: own.kind,
      theme: own.theme,
      changesUi: own.targets.length > 0,
      skills: own.skills,
      installed: true,
      off: entry.enabled === false || (own.kind === 'mod' && modsOff),
      removable: true,
    };
  }

  /** `list` is what the catalog gave: the registered folders and the registry. */
  function list({ dir, list: registry }) {
    const config = readConfig();
    const features = shippedFeatures(featuresDir);
    const restart = restartList(config, features);
    const listed = registry.filter((l) => isHubKind(l.kind));
    const mine = extEntries(config).flatMap(([e, kind]) => (kind.list === 'addons' ? [] : [e]));
    const ids = new Set([...listed, ...mine, ...features.filter((f) => isOn(config, f))].map((e) => e.id));
    const toolState = toolPlugins(dir);
    const hub = [...ids].map((id) => ({
      ...hubRow(id, { listed: listed.find((l) => l.id === id), config, features, toolState }),
      waits: restart.includes(id),
    }));
    return { hub, restart };
  }

  const checkId = (id) => {
    if (!ID_RE.test(id ?? '')) throw fail(400, 'Not an extension of the list');
  };

  /** Rejects with 409 `{code: 'confirm', brings, shown}` until `shown` comes back: the user confirmed that answer. */
  async function install({ dir, id, shown: confirmed }) {
    checkId(id);
    const features = shippedFeatures(featuresDir);
    const listed = await catalog.find(id, isHubKind);
    const row = hubRow(id, { listed, config: readConfig(), features, toolState: toolPlugins(dir) });
    if (row.installed) throw fail(409, `${row.name} is already installed`);
    const { about, shown } = await catalog.preview(listed, dir);
    if (confirmed !== shown) {
      const { kind, code, looks, skills = false, notes = [], source = null, sha = null } = about;
      throw fail(409, `${row.name} needs a confirm`, { code: 'confirm', shown, brings: { kind, code, looks, skills, notes, source, sha } });
    }
    await catalog.install(listed, about, ['--dir', dir], { dir, scope: 'global' });
    // Removed and installed again since the start, with the same code: the hub has it loaded, but stopped.
    if (about.kind === 'app' && !restartList(readConfig(), features).includes(id)) await startApp(id);
    return {};
  }

  // Only the plugin of a built-in tool goes, and only of one that the list shows as a skill.
  async function removeSkill({ dir, id, confirm }) {
    const state = toolPlugins(dir)(id);
    await catalog.find(id, (kind) => kind === 'skill');
    if (!state || state === 'missing') throw fail(404, `The plugin of ${id} is not installed`);
    if (confirm !== true) {
      throw fail(409, `${id} needs a confirm`, {
        code: 'confirm',
        goes: { kind: 'skill', code: [], looks: [], copy: false },
        stays: { folder: null, otherDirs: readConfig().configDirs?.length > 1 },
      });
    }
    await runRemove(dir, id);
    return {};
  }

  async function runRemove(dir, id) {
    const r = await run(['ext', 'remove', id, '--dir', dir], { dir, scope: 'global' });
    if (!r.ok) throw fail(500, r.output || `ext remove ${id} failed`);
  }

  /** Rejects with 409 `{code: 'confirm', …}` and what goes and what stays, until `confirm`. */
  async function remove({ dir, id, confirm = false }) {
    checkId(id);
    if (isBuiltIn(id)) return removeSkill({ dir, id, confirm });
    const config = readConfig();
    const feature = readFeature(id, featuresDir);
    const own = feature ? null : installedExtension(config, hubDir, id);
    if (feature ? !isOn(config, feature) : !own) throw fail(404, `${id} is not installed`);
    const isAddon = own?.kind === 'addon';
    if (confirm !== true) {
      const usage = isAddon ? await addonUsage(dir, id) : null;
      throw fail(409, `${id} needs a confirm`, {
        code: 'confirm',
        goes: {
          kind: own?.kind ?? 'feature',
          ...(own?.brings() ?? { code: [], looks: [] }),
          copy: !!own?.clone,
          otherDirs: (isAddon || !!own?.skills) && entryDirs(config, own.entry).some((d) => d !== dir),
          ...(usage && { usage }),
        },
        stays: { folder: own?.entry.source === 'local' ? own.entry.path : null },
      });
    }
    const isApp = own?.kind === 'app';
    if (isApp) await stopApp(id);
    try {
      await runRemove(dir, id);
    } catch (e) {
      if (isApp) await startApp(id);
      throw e;
    }
    return own?.clone && fs.existsSync(own.clone) ? { leftover: own.clone } : {};
  }

  return { list, install, remove };
}

module.exports = { createHubExtensions };
