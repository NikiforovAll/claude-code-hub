const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');

function shortcut(name, open, icon) {
  const file = `/icons/open-${icon}.png`;
  const src = fs.existsSync(path.join(PUBLIC, file)) ? file : '/icons/open-puzzle.png';
  return { name, url: `/?open=${encodeURIComponent(open)}`, icons: [{ src, sizes: '96x96', type: 'image/png' }] };
}

// The installed app's right-click menu on the taskbar. Hidden apps are in it: they have no tab key.
function pageManifest(apps, actions) {
  const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'manifest.json'), 'utf8'));
  manifest.shortcuts = [
    ...(actions['inbox.open'] ? [shortcut('Session inbox', 'inbox', 'inbox')] : []),
    ...apps.map((a) => shortcut(a.name, a.id, a.icon)),
  ];
  return manifest;
}

module.exports = { pageManifest };
