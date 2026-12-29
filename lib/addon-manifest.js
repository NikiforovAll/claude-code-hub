'use strict';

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
  return { name: text(m.title) ?? m.id, icon: text(m.icon), place: placeOf(m.place) ?? 'rail', needs, hints: hintsOf(m.paramHints, needs), url: text(m.url), run: text(m.run), plugin: text(m.plugin?.name), tagline: text(m.listing?.tagline) };
}

module.exports = { fromManifest, hintsOf, neededParams, placeOf, text };
