'use strict';

const { isSvgFile, readSvgIcon, svgError } = require('./addon-icon');
const { settingsError } = require('./settings-schema');

const PLACES = ['rail', 'pane'];

// The settings of a manifest or a registry item. A list that Kanban will refuse counts as none here.
const settingsOf = ({ settings = [] }) => (settingsError(settings, { addon: true }) ? [] : settings);

const text = (v) => (typeof v === 'string' ? v : null);
const placeOf = (p) => (PLACES.includes(p) ? p : null);

// The icon of a manifest or a registry item: `icon` is one or two characters, `iconSvg` the text of an SVG file. The name of the
// file is never `icon`, because the page would cut it to two characters.
const iconOf = ({ icon, iconSvg }) => ({
  icon: isSvgFile(icon) ? null : text(icon),
  ...(iconSvg && !svgError(iconSvg) && { iconSvg }),
});

/** @param {string} [root] the folder of the add-on, to read an SVG icon from */
function fromManifest(m, root) {
  const iconSvg = root && isSvgFile(m.icon) ? readSvgIcon(root, m.icon).svg : null;
  return { name: text(m.title) ?? m.id, ...iconOf(m), ...(iconSvg && { iconSvg }), place: placeOf(m.place) ?? 'rail', settings: settingsOf(m), url: text(m.url), run: text(m.run), plugin: text(m.plugin?.name), tagline: text(m.listing?.tagline) };
}

module.exports = { fromManifest, iconOf, placeOf, settingsOf, text };
