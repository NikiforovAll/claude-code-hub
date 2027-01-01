'use strict';

const { isObject, selectApps } = require('./apps');
const { userKeys } = require('./keymap');
const { settingDefault, settingValueError, validSettingValue } = require('./settings-schema');

// The first value is the default.
const CHOICES = { configDirSwitch: ['palette', 'swap'], animations: ['system', 'on', 'off'] };
const DEFAULT_POOL_SIZE = 3;
const MAX_POOL_SIZE = 8;
const VOICE_PROVIDERS = ['hex', 'browser'];
const APP_STATES = ['shown', 'hidden', 'off'];

const validPoolSize = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_POOL_SIZE;

const choice = (key) => (saved) => (CHOICES[key].includes(saved?.[key]) ? saved[key] : CHOICES[key][0]);
const configDirSwitch = choice('configDirSwitch');
const animations = choice('animations');

function poolSize(saved, flag) {
  if (flag !== null && flag !== undefined) return Math.max(1, parseInt(flag, 10) || DEFAULT_POOL_SIZE);
  return validPoolSize(saved?.poolSize) ? saved.poolSize : DEFAULT_POOL_SIZE;
}

// The keys the running hub applies at once, so it keeps them in memory.
const LIVE_SETTINGS = [...Object.keys(CHOICES), 'poolSize'];

function copyLive(from, to) {
  for (const k of LIVE_SETTINGS) if (from[k] !== undefined) to[k] = from[k];
}

// Every app the `apps` list can turn on, in tab order, with the state its entry gives it.
function appSettings(entries = [], base) {
  return selectApps(entries, base, { includeOff: true }).apps.map((a) => ({
    ...a,
    state: !a.enabled ? 'off' : a.hidden ? 'hidden' : 'shown',
  }));
}

// What the running hub would do differently after a restart: the apps it spawns and how.
function appsShape(apps) {
  return JSON.stringify(apps.filter((a) => a.state !== 'off').map((a) => [a.id, a.state, a.deferredStart]));
}

const objectOr = (v) => (isObject(v) ? v : {});

// The settings of an app or a mod from its manifest list and the `settings` of its entry. A saved value
// that the manifest no longer allows gives the default.
function settingValues(schema, saved) {
  const own = objectOr(saved);
  return Object.fromEntries(schema.map((s) => [s.key, Object.hasOwn(own, s.key) && validSettingValue(s, own[s.key]) ? own[s.key] : settingDefault(s)]));
}

function settingsPatchError(schema = [], settings) {
  if (!isObject(settings)) return 'settings must be an object';
  for (const [key, value] of Object.entries(settings)) {
    const s = schema.find((x) => x.key === key);
    if (!s) return `There is no setting "${key}"`;
    const error = settingValueError(s, value);
    if (error) return `${s.label} ${error}`;
  }
  return null;
}

// Only a value that differs from the default is written.
function withSettings(entry, schema, patch) {
  const error = settingsPatchError(schema, patch);
  if (error) return { error };
  const values = { ...objectOr(entry.settings) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === settingDefault(schema.find((s) => s.key === key))) delete values[key];
    else values[key] = value;
  }
  const next = { ...entry, settings: values };
  if (!Object.keys(values).length) delete next.settings;
  return { entry: next };
}

// `saved` is config.json as on disk. Returns the new config, or {error}. Only the keys the
// patch names change; an app entry keeps its other fields (port, path, source). `schemas` maps an
// app id to the settings list of its manifest, and `modSchemas` does so for a mod id.
function applySettings(saved, patch, base, schemas = {}, apps = [], modSchemas = {}) {
  if (!patch || typeof patch !== 'object') return { error: 'body must be an object' };
  const next = { ...saved };
  if (patch.keys !== undefined) {
    const { keys, lines } = userKeys(patch.keys, apps);
    if (lines.length) return { error: lines.join('; ') };
    if (Object.keys(keys).length) next.keys = keys;
    else delete next.keys;
  }
  for (const [key, allowed] of Object.entries(CHOICES)) {
    if (patch[key] === undefined) continue;
    if (!allowed.includes(patch[key])) return { error: `${key} must be one of ${allowed.join(', ')}` };
    next[key] = patch[key];
  }
  if (patch.poolSize !== undefined) {
    if (!validPoolSize(patch.poolSize)) return { error: `poolSize must be an integer from 1 to ${MAX_POOL_SIZE}` };
    next.poolSize = patch.poolSize;
  }
  if (patch.voice !== undefined) {
    const provider = patch.voice?.provider;
    if (!VOICE_PROVIDERS.includes(provider)) return { error: `voice.provider must be one of ${VOICE_PROVIDERS.join(', ')}` };
    next.voice = { ...objectOr(saved.voice), provider };
  }
  if (patch.app !== undefined) {
    const { id, state, deferredStart, settings } = patch.app ?? {};
    const current = appSettings(saved.apps, base);
    if (!current.some((a) => a.id === id)) return { error: `Unknown app "${id}"` };
    if (state !== undefined && !APP_STATES.includes(state))
      return { error: `state must be one of ${APP_STATES.join(', ')}` };
    if (deferredStart !== undefined && typeof deferredStart !== 'boolean')
      return { error: 'deferredStart must be a boolean' };
    if (state === 'off' && current.every((a) => a.id === id || a.state === 'off'))
      return { error: 'At least one app must stay on' };
    let entries = Array.isArray(saved.apps) ? [...saved.apps] : [];
    // Listed apps come first, so a new entry appended at the end would move its tab. Listing
    // every app in its current order keeps the order.
    if (!entries.some((e) => e?.id === id)) {
      const others = entries.filter((e) => !current.some((a) => a.id === e?.id));
      entries = [...current.map((a) => entries.find((e) => e?.id === a.id) ?? { id: a.id }), ...others];
    }
    const i = entries.findIndex((e) => e?.id === id);
    const r = settings === undefined ? { entry: { ...entries[i] } } : withSettings(entries[i], schemas[id], settings);
    if (r.error) return r;
    const { entry } = r;
    if (state !== undefined) {
      entry.enabled = state !== 'off';
      entry.hidden = state === 'hidden';
    }
    if (deferredStart !== undefined) entry.deferredStart = deferredStart;
    entries[i] = entry;
    next.apps = entries;
  }
  if (patch.mod !== undefined) {
    const { id, settings } = patch.mod ?? {};
    const mods = Array.isArray(saved.mods) ? [...saved.mods] : [];
    const i = mods.findIndex((e) => e?.id === id);
    if (i < 0 || !modSchemas[id]) return { error: `Unknown mod "${id}"` };
    const r = withSettings(mods[i], modSchemas[id], settings);
    if (r.error) return r;
    mods[i] = r.entry;
    next.mods = mods;
  }
  return { config: next };
}

module.exports = {
  VOICE_PROVIDERS,
  animations,
  copyLive,
  MAX_POOL_SIZE,
  appSettings,
  appsShape,
  applySettings,
  configDirSwitch,
  poolSize,
  settingValues,
};
