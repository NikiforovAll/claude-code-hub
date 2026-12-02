'use strict';

const { isObject, validPort } = require('./apps');

function cleanDirPorts(raw) {
  if (!isObject(raw)) return {};
  const out = {};
  for (const [dir, ports] of Object.entries(raw)) {
    if (!isObject(ports)) continue;
    const kept = Object.fromEntries(Object.entries(ports).filter(([, p]) => validPort(p)));
    if (Object.keys(kept).length) out[dir] = kept;
  }
  return out;
}

// The saved ports of `dir`, with any app missing from them given a free port. A dir with no saved
// ports gets the first whole block at or above `base` that nothing else holds.
function assignPorts(dirPorts, dir, appIds, { base, reserved = [] }) {
  const saved = dirPorts[dir] || {};
  const taken = new Set(reserved);
  for (const [d, ports] of Object.entries(dirPorts)) if (d !== dir) for (const p of Object.values(ports)) taken.add(p);
  const own = Object.fromEntries(appIds.filter((id) => saved[id] && !taken.has(saved[id])).map((id) => [id, saved[id]]));
  for (const p of Object.values(own)) taken.add(p);
  const missing = appIds.filter((id) => !own[id]);
  if (!missing.length) return own;
  // One block of ports per dir, so a single `netsh ... excludedportrange` can reserve a dir's set.
  const size = Math.max(10, appIds.length);
  if (!Object.keys(own).length) {
    for (let start = base; start + size - 1 <= 65535; start += size) {
      const block = appIds.map((_, i) => start + i);
      if (block.every((p) => !taken.has(p))) return Object.fromEntries(appIds.map((id, i) => [id, block[i]]));
    }
    return {};
  }
  let p = base;
  for (const id of missing) {
    while (p <= 65535 && taken.has(p)) p++;
    if (p > 65535) break;
    own[id] = p;
    taken.add(p++);
  }
  return own;
}

// cck stores the keys of ~/.claude without a prefix, so that dir keeps the hub's base ports and
// with them its saved browser state. Chosen once and saved, so a launch with another
// CLAUDE_CONFIG_DIR does not move it.
function chooseLegacyDir({ saved, dirs, claudeHome }) {
  if (saved && dirs.includes(saved)) return saved;
  return dirs.includes(claudeHome) ? claudeHome : dirs[0];
}

module.exports = { assignPorts, chooseLegacyDir, cleanDirPorts };
