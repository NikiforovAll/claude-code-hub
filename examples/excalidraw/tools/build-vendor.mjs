// Builds ../vendor from the packages in package.json. Only a maintainer runs it: node tools/build-vendor.mjs
// It installs the packages in a temp folder, so the repo gets no node_modules.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { fontLicense, fromFont, fromPackage, fromRepository } from './licenses.mjs';

const here = import.meta.dirname;
const vendor = path.join(here, '../vendor');
const temp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'excalidraw-vendor-'));
const FONT_HOST = '`https://esm.sh/${';
const LOCALE = /^(?!en-)[a-z]{2,3}-[A-Za-z]{2,4}-[A-Z0-9]+(-[A-Z0-9]+)?\.js$|^percentages-/;
const LICENSES = 'licenses/THIRD-PARTY.txt';
const BETWEEN = `\n${'-'.repeat(80)}\n\n`;
const NO_TEXT = 'The package and its repository have no license text.';
const ENTRY = `
import React from 'react';
export { React };
export { createRoot } from 'react-dom/client';
export {
  CaptureUpdateAction, Excalidraw, MainMenu, convertToExcalidrawElements, exportToBlob, restore, restoreElements, serializeAsJSON,
} from '@excalidraw/excalidraw';
export const mermaidToExcalidraw = () => import('@excalidraw/mermaid-to-excalidraw');
`;

function install() {
  for (const name of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(here, name), path.join(temp, name));
  const { status } = spawnSync('npm ci --ignore-scripts --no-audit --no-fund', { cwd: temp, stdio: 'inherit', shell: true });
  if (status !== 0) throw new Error('npm ci failed');
}

async function bundle(out) {
  const { build, stop } = createRequire(path.join(temp, 'package.json'))('esbuild');
  const { metafile } = await build({
    stdin: { contents: ENTRY, resolveDir: temp, sourcefile: 'entry.js' },
    entryNames: 'entry',
    absWorkingDir: temp,
    outdir: out,
    bundle: true,
    format: 'esm',
    splitting: true,
    minify: true,
    metafile: true,
    target: 'chrome120',
    define: { 'process.env.NODE_ENV': '"production"' },
    conditions: ['production'],
    legalComments: 'none',
    logLevel: 'warning',
  });
  // Its process holds esbuild.exe, and the temp folder could not be deleted.
  await stop();
  return metafile;
}

// Excalidraw always adds a font address on esm.sh. The page must make no remote request.
function useOwnFonts(out) {
  let found = 0;
  for (const name of fs.readdirSync(out)) {
    const file = path.join(out, name);
    const text = fs.readFileSync(file, 'utf8');
    const count = text.split(FONT_HOST).length - 1;
    if (!count) continue;
    found += count;
    fs.writeFileSync(file, text.replace(FONT_HOST, '`${location.origin}/vendor/${'));
  }
  if (found !== 1) throw new Error(`Expected the esm.sh font address once, found it ${found} times`);
}

// The texts in the repo by their first line, so a repository that is gone later takes no text away.
function savedLicenses() {
  const file = path.join(vendor, LICENSES);
  const parts = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(BETWEEN) : [];
  const entries = parts.map((part) => [part.slice(0, part.indexOf('\n')), part.slice(part.indexOf('\n')).trim()]);
  return new Map(entries.filter(([, text]) => text !== NO_TEXT));
}

async function writeLicenses(metafile, out) {
  const packages = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const [, dir, name] = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(input) ?? [];
    if (dir) packages.set(dir, name);
  }
  const texts = savedLicenses();
  const sorted = [...packages].sort((a, b) => a[1].localeCompare(b[1]));
  const parts = await Promise.all(
    sorted.map(async ([dir, name]) => {
      const root = path.join(temp, dir);
      const { version, license } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      const title = `${name} ${version} (${license ?? 'see the text'})`;
      const own = fromPackage(root);
      if (!own && !texts.has(title)) texts.set(title, fromRepository(name, version));
      const text = own ?? (await texts.get(title));
      if (!text) console.warn(`No license text: ${title}`);
      return `${title}\n\n${text ?? NO_TEXT}\n`;
    }),
  );
  const fonts = await Promise.all(
    fs.readdirSync(path.join(out, 'fonts')).map(async (family) => {
      const license = fontLicense(family);
      if (!license) return console.warn(`No license text: font ${family}`);
      const title = `Font ${family} (${license})`;
      return `${title}\n\n${texts.get(title) ?? (await fromFont(family))}\n`;
    }),
  );
  fs.mkdirSync(path.join(out, 'licenses'));
  fs.writeFileSync(path.join(out, LICENSES), [...parts, ...fonts.filter(Boolean)].join(BETWEEN));
  return packages.size;
}

const mb = (bytes) => `${(bytes / 1e6).toFixed(2)} MB`;

// The files that a page loads at the start: the entry and what it imports without `import()`.
function startFiles(metafile, out) {
  const names = new Map(Object.entries(metafile.outputs));
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const { path: to, kind } of names.get(file).imports) if (kind === 'import-statement' && names.has(to)) visit(to);
  };
  visit([...names.keys()].find((file) => path.basename(file) === 'entry.js'));
  return [...seen].map((file) => fs.readFileSync(path.join(out, path.basename(file))));
}

function writeReadme(metafile, out, packages) {
  const versions = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).dependencies;
  const mermaid = JSON.parse(fs.readFileSync(path.join(temp, 'node_modules/@excalidraw/mermaid-to-excalidraw/package.json'), 'utf8')).version;
  const sum = (list) => list.reduce((n, body) => n + body.length, 0);
  const files = fs.readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
  const scripts = files.filter((f) => f.endsWith('.js'));
  const fonts = files.filter((f) => f.endsWith('.woff2'));
  const size = (list) => mb(list.reduce((n, f) => n + fs.statSync(f).size, 0));
  const start = startFiles(metafile, out);
  const text = `# Libraries

Built by \`tools/build-vendor.mjs\`. Do not edit these files. To update, change the versions in \`tools/package.json\`, run \`npm install --package-lock-only\` there, then \`node tools/build-vendor.mjs\`.

| Package | Version | License |
|---|---|---|
| @excalidraw/excalidraw | ${versions['@excalidraw/excalidraw']} | MIT |
| @excalidraw/mermaid-to-excalidraw, with Mermaid | ${mermaid} | MIT |
| react, react-dom | ${versions.react} | MIT |

The bundle has ${packages} packages. Their licenses are in \`licenses/THIRD-PARTY.txt\`. The build tool is esbuild ${versions.esbuild} (MIT).

The build differs from the packages in three ways:

- The font address on esm.sh is replaced with \`/vendor/\` of the page, so the page makes no remote request.
- Only the English texts are included.
- The Chinese hand font Xiaolai (12.6 MB) is not included. Chinese text shows in a font of the system.

| Part | Files | Size |
|---|---|---|
| Script at the start | ${start.length} | ${mb(sum(start))}, ${mb(sum(start.map((b) => gzipSync(b))))} with gzip |
| Script loaded later, mostly Mermaid | ${scripts.length - start.length} | ${mb(sum(scripts.map((f) => fs.readFileSync(f))) - sum(start))} |
| Styles | 1 | ${size([path.join(out, 'excalidraw.css')])} |
| Fonts | ${fonts.length} | ${size(fonts)} |
`;
  fs.writeFileSync(path.join(out, 'README.md'), text);
  console.log(text.slice(text.indexOf('| Part')));
}

try {
  install();
  const out = path.join(temp, 'out');
  const metafile = await bundle(out);
  useOwnFonts(out);
  for (const name of fs.readdirSync(out)) if (LOCALE.test(name)) fs.rmSync(path.join(out, name));
  const dist = path.join(temp, 'node_modules/@excalidraw/excalidraw/dist/prod');
  fs.copyFileSync(path.join(dist, 'index.css'), path.join(out, 'excalidraw.css'));
  fs.cpSync(path.join(dist, 'fonts'), path.join(out, 'fonts'), { recursive: true, filter: (from) => path.basename(from) !== 'Xiaolai' });
  writeReadme(metafile, out, await writeLicenses(metafile, out));
  fs.rmSync(vendor, { recursive: true, force: true });
  fs.cpSync(out, vendor, { recursive: true });
} finally {
  await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
