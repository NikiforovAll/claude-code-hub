'use strict';

// The categories of extensions. `extension-categories.json` is the only list of them, in the order they show, and each
// registry entry names one by its id. The hub's package ships both, so `ext list` needs no network.

const fs = require('node:fs');
const path = require('node:path');
const { HUB_ROOT } = require('./apps');
const { readJson } = require('./plugin-status');

const CONTENT = path.join(HUB_ROOT, 'website', 'src', 'content');
const OTHER = 'Other';

const readCategories = (dir = CONTENT) => JSON.parse(fs.readFileSync(path.join(dir, 'extension-categories.json'), 'utf8'));

function categoryError(category, categories) {
  const ids = categories.map((c) => c.id).join(', ');
  if (category === undefined) return `category is missing: set one of ${ids}`;
  return categories.some((c) => c.id === category) ? null : `category "${category}" is not one of ${ids}`;
}

/** `items` by category, in the order of the list. An item with no known category goes under Other, last. */
function sectionsOf(items, categories, categoryOf) {
  const sections = [...categories, { id: null, name: OTHER }].map((c) => ({ ...c, items: [] }));
  for (const x of items) {
    const category = categoryOf(x);
    (sections.find((s) => s.id === category) ?? sections.at(-1)).items.push(x);
  }
  return sections.filter((s) => s.items.length > 0);
}

/** The category that this hub's copy of the registry gives an extension, or null. */
const shippedCategory = (id, dir = CONTENT) => readJson(path.join(dir, 'extensions', `${id}.json`))?.category ?? null;

module.exports = { categoryError, readCategories, sectionsOf, shippedCategory };
