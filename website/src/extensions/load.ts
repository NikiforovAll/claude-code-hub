import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// Astro bundles this module, so paths come from the website folder the build runs in, not from import.meta.url.
const SITE = process.cwd();
const REGISTRY = path.join(SITE, 'src', 'content', 'extensions');
const CACHE = path.join(SITE, 'node_modules', '.cache', 'extensions');
const { manifestError, listedPlugin, APPS } = createRequire(path.join(SITE, 'package.json'))('../lib/apps.js');
const { fromManifest, iconOf } = createRequire(path.join(SITE, 'package.json'))('../lib/addon-manifest.js');
const { isSvgFile, svgError } = createRequire(path.join(SITE, 'package.json'))('../lib/addon-icon.js');
const { categoryError, readCategories, sectionsOf } = createRequire(path.join(SITE, 'package.json'))('../lib/ext-categories.js');
const { isContained } = createRequire(path.join(SITE, 'package.json'))('../lib/contain.js');

const SOURCE_RE = /^github:([\w.-]+)\/([\w.-]+)(?:\/(.+))?$/;
const SHA_RE = /^[0-9a-f]{40}$/;

export interface Extension {
  id: string;
  name: string;
  // `skill` is the plugin of a built-in app: the hub already runs the app, so the entry lists only its plugin.
  kind: 'app' | 'addon' | 'feature' | 'mod' | 'skill';
  category: string;
  official: boolean;
  theme: boolean;
  // What the extension is made of: it can bring a skill and a mod.
  badges: string[];
  order: number;
  tagline: string;
  description?: string;
  tags: string[];
  screenshots: { src: string; alt: string; title?: string; caption?: string }[];
  card?: string;
  author?: string;
  homepage?: string;
  license?: string;
  requires: { hub?: string; node?: string; apps?: string[]; os?: string[]; tools?: { name: string; url?: string; optional?: boolean }[] };
  plugin?: string;
  // The pages that the mod changes.
  mod?: string[];
  // Set for a skill, to name the plugin in the uninstall command.
  pluginId?: string;
  source: string;
  sha: string;
  pinned: boolean;
  tree: string;
  // The recommended scope of an add-on, when it is not every session.
  scope?: 'session';
  // Of an add-on, for the hub's add-on list: where it opens, its rail glyph and its settings, of which the hub asks for the required ones.
  place?: 'rail' | 'pane';
  icon?: string | null;
  iconSvg?: string;
  settings?: { key: string; label: string; type: string; required?: boolean }[];
  url?: string;
  install: string;
}

export interface Category {
  id: string;
  name: string;
}

// In the order that they show.
const loadCategories = (): Category[] => readCategories();
export const byCategory = (extensions: Extension[]): (Category & { items: Extension[] })[] =>
  sectionsOf(extensions, loadCategories(), (x: Extension) => x.category);

// EXTENSIONS_LOCAL=<id>=<dir>,… reads those extensions from local folders (relative to website/), to preview a
// manifest before its commit is pushed. The deploy build does not set it.
function localDirs(): Map<string, string> {
  const pairs = (process.env.EXTENSIONS_LOCAL ?? '').split(',').filter(Boolean);
  return new Map(pairs.map((p) => p.split('=', 2) as [string, string]).map(([id, dir]) => [id, path.resolve(SITE, dir)]));
}

// A file of the extension at a commit, or null when it does not exist. Cached by SHA, because a commit never changes.
async function readAt(src: { owner: string; repo: string; subdir: string }, sha: string, rel: string, local?: string) {
  if (local) {
    const file = path.join(local, rel);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  }
  const key = path.join(CACHE, src.owner, src.repo, sha, src.subdir, rel);
  if (fs.existsSync(key)) return fs.readFileSync(key, 'utf8');
  if (fs.existsSync(`${key}.missing`)) return null;
  const url = `https://raw.githubusercontent.com/${src.owner}/${src.repo}/${sha}/${[src.subdir, rel].filter(Boolean).join('/')}`;
  const res = await fetch(url);
  fs.mkdirSync(path.dirname(key), { recursive: true });
  if (res.status === 404) {
    fs.writeFileSync(`${key}.missing`, '');
    return null;
  }
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const text = await res.text();
  fs.writeFileSync(key, text);
  return text;
}

// The commit at the tip of the default branch. Kept per process, so a dev server asks once, not on every page view.
// git ls-remote, because the REST API allows 60 requests an hour per IP without a token.
const heads = new Map<string, Promise<string>>();
function head(owner: string, repo: string): Promise<string> {
  const key = `${owner}/${repo}`;
  if (!heads.has(key)) {
    const sha = execFileAsync('git', ['ls-remote', `https://github.com/${key}.git`, 'HEAD'], { timeout: 30_000 }).then(
      ({ stdout }) => {
        const text = stdout.split(/\s/)[0];
        if (!SHA_RE.test(text)) throw new Error(`${key}: default branch head: ${stdout.slice(0, 200)}`);
        return text;
      },
    );
    sha.catch(() => heads.delete(key));
    heads.set(key, sha);
  }
  return heads.get(key)!;
}

async function loadOne(file: string, local: Map<string, string>, categories: Category[]): Promise<Extension> {
  const id = path.basename(file, '.json');
  const entry = JSON.parse(fs.readFileSync(path.join(REGISTRY, file), 'utf8'));
  const m = SOURCE_RE.exec(entry.source ?? '');
  if (!m) throw new Error(`${file}: source is not github:<owner>/<repo>[/<dir>]`);
  const pinned = entry.sha !== undefined;
  if (pinned && !SHA_RE.test(entry.sha)) throw new Error(`${file}: sha is not a full commit SHA`);
  // Only an official extension follows its default branch: every other one was reviewed at the commit it pins.
  if (!pinned && entry.official !== true) throw new Error(`${file}: sha is missing`);
  const uncategorized = categoryError(entry.category, categories);
  if (uncategorized) throw new Error(`${file}: ${uncategorized}`);
  const src = { owner: m[1], repo: m[2], subdir: m[3] ?? '' };
  const sha: string = pinned ? entry.sha : await head(src.owner, src.repo);
  const dir = local.get(id);
  let kind: Extension['kind'] | undefined;
  let text: string | null = null;
  for (const [k, name] of [['app', 'hub-app.json'], ['addon', 'addon.json'], ['feature', 'feature.json'], ['mod', 'mod.json']] as const) {
    const found = await readAt(src, sha, name, dir);
    if (found === null) continue;
    if (kind) throw new Error(`${file}: ${entry.source}@${sha} has two main manifests, of kind ${kind} and ${k}`);
    [kind, text] = [k, found];
  }
  if (text === null || !kind) throw new Error(`${file}: no hub-app.json, addon.json, feature.json or mod.json at ${entry.source}@${sha}`);
  const manifest = JSON.parse(text);
  // cck owns the add-on manifest and checks it on install; the site reads only what it shows.
  // The app manifest is checked against a folder that does not exist, so containment is a check of the path text.
  const err =
    kind === 'addon'
      ? addonError(manifest, id)
      : kind === 'feature'
        ? featureError(manifest, id)
        : kind === 'mod'
          ? modError(manifest, id)
          : manifestError(manifest, id, path.resolve(SITE, '.extension-root'));
  if (err) throw new Error(`${file}: ${err}`);
  const listing = manifest.listing ?? {};
  if (!listing.tagline) throw new Error(`${file}: listing.tagline is missing`);
  const at = (rel: string) => `https://raw.githubusercontent.com/${src.owner}/${src.repo}/${sha}/${[src.subdir, rel].filter(Boolean).join('/')}`;
  const shots = (listing.screenshots ?? []).map(
    (s: { path?: string; url?: string; alt: string; title?: string; caption?: string; card?: boolean }) => ({
      src: s.url ?? at(s.path!),
      alt: s.alt,
      title: s.title,
      caption: s.caption,
      card: s.card === true,
    }),
  );
  if (entry.scope !== undefined && (kind !== 'addon' || entry.scope !== 'session')) throw new Error(`${file}: scope is not "session" on an add-on`);
  const name = (kind === 'app' ? manifest.name : manifest.title) ?? id;
  const readJson = async (rel: string) => {
    const json = await readAt(src, sha, rel, dir);
    if (json === null) throw new Error(`${file}: no ${rel} at ${entry.source}@${sha}`);
    return JSON.parse(json);
  };
  let mod = kind === 'mod' ? Object.keys(manifest.targets) : undefined;
  if (kind === 'app' && manifest.mod) {
    const modManifest = await readJson(`${manifest.mod}/mod.json`);
    const invalid = modError(modManifest, id);
    if (invalid) throw new Error(`${file}: ${invalid}`);
    mod = Object.keys(modManifest.targets);
  }
  let pluginId: string | undefined;
  if (kind === 'app' && APPS.some((a: { id: string }) => a.id === id)) {
    kind = 'skill';
    if (!manifest.plugin) throw new Error(`${file}: a built-in app is listed for its plugin, and hub-app.json has none`);
    const marketFile = `${manifest.plugin.marketplace}/.claude-plugin/marketplace.json`;
    pluginId = listedPlugin(await readJson(marketFile), manifest.plugin, `${file}: ${marketFile}`).id;
  }
  const theme = kind === 'mod' && Array.isArray(manifest.themes) && manifest.themes.length > 0;
  const badges = [
    entry.official === true && 'Official',
    kind === 'addon' && 'Add-on',
    kind === 'feature' && 'Feature',
    manifest.plugin && 'Skill',
    mod && 'Mod',
    theme && 'Theme',
  ].filter(Boolean) as string[];
  const { settings, url } = fromManifest(manifest);
  // The text of the file goes in the registry, so the hub shows the icon of an add-on that is not installed with no second request.
  let iconSvg: string | null = null;
  if (kind === 'addon' && isSvgFile(manifest.icon)) {
    const rel = path.posix.normalize(manifest.icon.trim().replaceAll('\\', '/'));
    const root = path.resolve(SITE, '.extension-root');
    const inside = isContained(path.resolve(root, rel), root);
    if (inside) iconSvg = await readAt(src, sha, rel, dir);
    const problem = !inside ? "is outside the add-on's folder" : iconSvg === null ? 'is missing' : svgError(iconSvg);
    if (problem) throw new Error(`${file}: ${manifest.icon} ${problem}`);
  }
  return {
    id,
    pluginId,
    name,
    kind,
    category: entry.category,
    official: entry.official === true,
    theme,
    badges,
    order: typeof entry.order === 'number' ? entry.order : Number.MAX_SAFE_INTEGER,
    tagline: listing.tagline,
    description: listing.description,
    tags: listing.tags ?? [],
    screenshots: shots,
    card: (shots.find((s) => s.card) ?? shots[0])?.src,
    author: listing.author,
    homepage: listing.homepage,
    license: listing.license,
    requires: manifest.requires ?? {},
    plugin: manifest.plugin?.name,
    mod,
    source: entry.source,
    sha,
    pinned,
    tree: `https://github.com/${src.owner}/${src.repo}/tree/${pinned ? sha : 'HEAD'}/${src.subdir}`,
    scope: entry.scope,
    ...(kind === 'addon' && { place: manifest.place ?? 'rail', ...iconOf({ icon: manifest.icon, iconSvg }), settings, url }),
    install: `claude-code-hub ext install ${id}${entry.scope ? ` --scope ${entry.scope}` : ''}`,
  };
}

function addonError(m: { kind?: unknown; id?: unknown; title?: unknown; url?: unknown; place?: unknown }, id: string): string | null {
  if (m.kind !== 'addon') return 'addon.json kind is not "addon"';
  if (m.id !== id) return `addon.json id is not ${id}`;
  if (typeof m.title !== 'string' || typeof m.url !== 'string') return 'addon.json needs title and url';
  if (m.place !== undefined && m.place !== 'rail' && m.place !== 'pane') return 'addon.json place is not "rail" or "pane"';
  return null;
}

function featureError(m: { kind?: unknown; id?: unknown; title?: unknown; config?: unknown }, id: string): string | null {
  if (m.kind !== 'feature') return 'feature.json kind is not "feature"';
  if (m.id !== id) return `feature.json id is not ${id}`;
  if (typeof m.title !== 'string' || !m.config || typeof m.config !== 'object') return 'feature.json needs title and config';
  return null;
}

// The hub's readMod checks the files on install; the site reads only what it shows.
function modError(m: { kind?: unknown; id?: unknown; title?: unknown; targets?: unknown }, id: string): string | null {
  if (m.kind !== 'mod') return 'mod.json kind is not "mod"';
  if (m.id !== id) return `mod.json id is not ${id}`;
  if (typeof m.title !== 'string' || !m.targets || typeof m.targets !== 'object') return 'mod.json needs title and targets';
  return null;
}

async function load(): Promise<Extension[]> {
  const local = localDirs();
  const categories = loadCategories();
  const files = fs.readdirSync(REGISTRY).filter((f) => f.endsWith('.json'));
  const all = await Promise.all(files.map((f) => loadOne(f, local, categories)));
  return all.sort((a, b) => a.order - b.order || Number(b.official) - Number(a.official) || a.name.localeCompare(b.name));
}

// An image on this site loads by path, so a dev server or preview shows a shot before it is deployed.
export function onSite(src: string): string {
  const home = new URL(import.meta.env.BASE_URL, import.meta.env.SITE).href;
  return src.startsWith(home) ? new URL(src).pathname : src;
}

let loading: Promise<Extension[]> | undefined;
export const loadExtensions = () => (import.meta.env.DEV ? load() : (loading ??= load()));
