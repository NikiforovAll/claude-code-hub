// The license text of a package, from its files or from its repository on GitHub at the bundled version. Null when there is none.
import fs from 'node:fs';
import path from 'node:path';

const FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'];
const clean = (text) => text.replaceAll('\r\n', '\n').trim();

// A failed request is an error: it does not mean that there is no text.
async function get(url) {
  const res = await fetch(url);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res;
}

export function fromPackage(root) {
  const names = fs.readdirSync(root).filter((name) => fs.statSync(path.join(root, name)).isFile());
  const read = (pattern) => {
    const name = names.find((n) => pattern.test(n));
    return name && clean(fs.readFileSync(path.join(root, name), 'utf8'));
  };
  const file = read(/^licen[cs]e/i);
  if (file) return file;
  // Only a section with the full text counts, not one that names the license.
  const section = /^#+ *licen[cs]e *\n([^]*?)(?=^#|$(?![^]))/im.exec(read(/^readme/i) ?? '')?.[1].trim();
  return section && /copyright/i.test(section) && /warrant/i.test(section) ? `From the README of the package:\n\n${section}` : null;
}

// The commit that npm has for the version, else its tag, else the last commit before it was published.
async function* commitsOf(repo, registry, { gitHead, version }) {
  if (gitHead) yield gitHead;
  yield `v${version}`;
  const { time } = await (await get(registry)).json();
  const res = await get(`https://api.github.com/repos/${repo}/commits?per_page=1&until=${time[version]}`);
  const [commit] = (await res?.json()) ?? [];
  if (commit) yield commit.sha;
}

export async function fromRepository(name, version) {
  const registry = `https://registry.npmjs.org/${name.replace('/', '%2f')}`;
  const about = await (await get(`${registry}/${version}`)).json();
  const { repository } = about;
  const repo = /github\.com[/:]([^/]+\/[^/#]+?)(?:\.git)?(?:[/#]|$)/.exec(repository?.url ?? repository ?? '')?.[1];
  if (!repo) return null;
  for await (const ref of commitsOf(repo, registry, about)) {
    for (const file of FILES) {
      const res = await get(`https://raw.githubusercontent.com/${repo}/${ref}/${file}`);
      if (res) return `From https://github.com/${repo}/blob/${ref}/${file}:\n\n${clean(await res.text())}`;
    }
  }
  return null;
}

const raw = (path) => `https://raw.githubusercontent.com/${path}`;

// By folder in vendor/fonts. The addresses name a commit, so the text cannot change.
const FONTS = {
  Assistant: {
    license: 'OFL-1.1',
    url: raw('hafontia-zz/Assistant/bb678f0dcc89dedf193fe2cd362fd0a180e69883/OFL.txt'),
    // The bundled version 3.000 has a newer notice than the file.
    notice:
      "Copyright 2020 The Assistant Project Authors (https://github.com/hafontia/Assistant). Copyright 2010 The Source Sans Pro Authors (https://github.com/adobe-fonts/source-sans-pro), with Reserved Font Name 'Source'. Source is a trademark of Adobe Systems Incorporated in the United States and/or other countries.",
  },
  Cascadia: { license: 'OFL-1.1', url: raw('microsoft/cascadia-code/0610f2df4356200adb93cb5bca2221b92ad6ee7e/LICENSE') },
  ComicShanns: {
    license: 'MIT',
    url: raw('excalidraw/excalidraw/a2ec2889babf7d2295469c6d90ebe77fae57df84/packages/excalidraw/fonts/ComicShanns/ComicShanns-Regular.sfd'),
    // The font source has the whole text in one field. The LICENSE of the first author does not name the later ones.
    pick: (text) => /^Copyright: (.+)$/m.exec(text)[1].replaceAll('\\n', '\n'),
  },
  Excalifont: {
    license: 'OFL-1.1',
    // Only the full font file has the text, and the bundled parts do not.
    file: 'Excalifont-LICENSE.txt',
    source: 'the name table of https://excalidraw.nyc3.cdn.digitaloceanspaces.com/fonts/Excalifont-Regular.woff2',
  },
  Liberation: {
    license: 'GPL-2.0 with exceptions',
    url: raw('liberationfonts/liberation-1.7-fonts/99a390676af7be27fcb477c6636dd5106290dda4/trunk/License.txt'),
    also: raw('liberationfonts/liberation-1.7-fonts/99a390676af7be27fcb477c6636dd5106290dda4/trunk/COPYING'),
    // The GPL asks for the source of the bundled version, so it is in the repo.
    notice:
      'Digitized data `2007 Ascender Corporation. All rights reserved.\n\nThis is Liberation Sans 1.05, in the WOFF2 format as Excalidraw ships it. The license is the License.txt that the project had with the source of this version, and it names the GNU General Public License v.2. The font file itself names no license.\n\nThe source of this version: tools/LiberationSans-1.05-source.tar.gz in this add-on, a copy from https://github.com/liberationfonts/liberation-1.7-fonts/tree/99a390676af7be27fcb477c6636dd5106290dda4/trunk',
  },
  Lilita: { license: 'OFL-1.1', url: raw('google/fonts/90abd17b4f97671435798b6147b698aa9087612f/ofl/lilitaone/OFL.txt') },
  Nunito: { license: 'OFL-1.1', url: raw('googlefonts/nunito/329a1d388ced15e1454f3a791d5ed4ff47313814/OFL.txt') },
  Virgil: { license: 'OFL-1.1', url: raw('excalidraw/virgil/45fe1d8e3dba504adbd87a90b20449862fc0cb4d/LICENSE.md') },
};

export const fontLicense = (family) => FONTS[family]?.license;

export async function fromFont(family) {
  const { url, also, file, source = url, notice, pick = (text) => text } = FONTS[family];
  const read = async (address) => {
    const res = await get(address);
    if (!res) throw new Error(`${address}: no text`);
    return res.text();
  };
  const text = file ? fs.readFileSync(path.join(import.meta.dirname, file), 'utf8') : await read(url);
  const parts = [`From ${source}:`, notice && `About the bundled font files:\n\n${notice}`, clean(pick(text))];
  if (also) parts.push(`From ${also}:`, clean(await read(also)));
  return parts.filter(Boolean).join('\n\n');
}
