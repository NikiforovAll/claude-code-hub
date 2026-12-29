'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const tty = require('node:tty');
const { parseArgs } = require('node:util');
const { APPS, HUB_MARKETPLACE, HUB_ROOT, ID_RE, hubMarketPlugin, selectApps, appRoot, readApp } = require('./apps');
const { isContained } = require('./contain');
const { readConfig, writeConfigFile } = require('./hub-config');
const { claudeEnv, hasClaude, installHubPlugin, installPlugin, marketplaceDir, reinstallPlugin, uninstallPlugin, report, run, runFile } = require('./install');
const { BUNDLED, bundledRoot, entryRoot, readMod } = require('./mods');
const { pluginChecker } = require('./plugin-status');
const { isNewer } = require('./update-check');

const USAGE = `Usage: claude-code-hub ext <command>

  ext install <name>     Install an extension from the registry, https://nikiforovall.blog/claude-code-hub/extensions/
  ext install github:<owner>/<repo>[/<folder>][@<commit or branch>]
                         Clone the extension into the hub dir, add it to the hub and install its plugin
  ext install <dir>      Run the extension in <dir> from the hub and install its plugin
                         For a folder in the current dir, write ./<dir>: a bare name is looked up in the registry first
  ext install <id>       Install the plugin of an app or a mod the hub has, or put an add-on on the dock, in a config dir
  ext list               List the extensions and the state of their plugins
  ext update <id>        Get the latest code of a GitHub extension, and install its plugin again
  ext remove <id>        Remove the extension's plugin and its entry, and the clone of a GitHub extension
                         For a built-in app (cost, memory, kanban), remove only its plugin from a config dir

  A Kanban dock add-on (addon.json) installs the same way: in place of a plugin, it goes on the
  Kanban dock of the config dir, for every session, or with --scope session for one session.

  A feature the hub ships (voice) is turned on by ext install <id> and off by ext remove <id>.

  A mod (mod.json) adds CSS and JS to the hub page and the apps, and can bring color themes and a plugin.
  The hub ships some mods (xmas, parchment-ink): ext install <id> finds them before the registry.
  Open the hub at /?nomods to load it with no mod. "modsEnabled": false in config.json
  or --no-mods turns every mod off.

  --hub-dir <path>       The hub dir (default CLAUDE_HUB_DIR, else ~/.claude-hub)
  An extension from GitHub or a folder runs code with your rights: its server, its plugin's hooks
  and its JS in the hub's pages. ext install and ext update say what runs and ask y/N first.
  An extension the hub ships (xmas, parchment-ink, voice) does not ask.

  --yes                  Install or update without asking
  --preview              With ext install: print what the extension brings as JSON, and install nothing
  --at <sha>             With ext install github:…: install this commit, and let updates follow the source as usual
  --scope <global|session>
                         Where ext install puts a dock add-on: in every session (default), or in one.
                         session needs a running board. Run it again in each session that needs the add-on
  --session <id>         The session for --scope session (default: the one this runs in)
  --from-sessions        With --scope global: move an add-on of single sessions to every session, and take it off
                         the single ones. Each session keeps the values it has
  --param <name=value>   A value that the URL of a dock add-on needs. Repeat it for each value
  --dir <path>           The config dir for plugin and dock steps (default CLAUDE_CONFIG_DIR, else ~/.claude)`;

const RESTART = '  Restart the hub to load the change.';
const REGISTRY = 'https://nikiforovall.blog/claude-code-hub/extensions.json';


function checkRequires(ctx, { id, requires }, config) {
  if (!requires) return;
  const fail = (why) => {
    throw new Error(`Cannot use ${id}: ${why}.`);
  };
  if (requires.hub && isNewer(requires.hub, ctx.hubVersion)) fail(`it needs hub ${requires.hub}, this hub is ${ctx.hubVersion}`);
  if (requires.node && isNewer(requires.node, ctx.nodeVersion)) fail(`it needs Node ${requires.node}, this is ${ctx.nodeVersion}`);
  const enabled = selectApps(config.apps, ctx.hubDir).apps.map((a) => a.id);
  const off = (requires.apps ?? []).filter((app) => !enabled.includes(app));
  if (off.length) fail(`it needs ${off.join(', ')} enabled in the hub`);
}

const isExt = (e) => typeof e?.id === 'string' && typeof e.source === 'string';

// [entry, kind] for each entry of the kinds' lists in config.json; extEntries keeps the extensions.
const allEntries = (config) => Object.values(KINDS).flatMap((kind) => (Array.isArray(config[kind.list]) ? config[kind.list] : []).map((e) => [e, kind]));
const extEntries = (config) => allEntries(config).filter(([e]) => isExt(e));

const withList = (config, kind, change) => ({ ...config, [kind.list]: change(config[kind.list] ?? []) });

function extEntry(config, id) {
  if (!id) throw new Error(USAGE);
  const found = extEntries(config).find(([e]) => e.id === id);
  if (!found) throw new Error(`"${id}" is not an extension. ext list shows them.`);
  return found;
}

// An add-on is on the dock of every session or of single ones, never both: a session with both entries shows it twice.
function checkScope(ctx, id, kind, entry) {
  const addonFlag = Object.entries({ '--scope session': ctx.scope === 'session', '--from-sessions': ctx.fromSessions, '--param': ctx.params.length }).find(([, on]) => on)?.[0];
  if (addonFlag && !kind?.sessionScope) throw new Error(`${id} is not a dock add-on: only an add-on installs with ${addonFlag}.`);
  if (ctx.fromSessions || !entry || (entry.scope ?? 'global') === ctx.scope) return;
  throw new Error(
    entry.scope === 'session'
      ? `${id} is installed for single sessions. Add --scope session to put it in this one. For every session, add --from-sessions.`
      : `${id} is already in every session. For single sessions, run ext remove ${id} first.`,
  );
}

const isGithub = (entry) => entry.source.startsWith('github:');
const clonePath = (hubDir, id) => path.join(hubDir, 'extensions', id);

function managedEntry(config, id, verb) {
  const found = extEntry(config, id);
  const [entry] = found;
  const { source } = entry;
  if (source === 'bundled' && verb === 'update') throw new Error(`${id} ships with the hub: it updates when the hub does.`);
  if (source !== 'local' && source !== 'bundled' && !isGithub(entry)) {
    throw new Error(`${id} has source "${source}": only a local, bundled or GitHub extension can ${verb}.`);
  }
  return found;
}

const rootOf = (ctx, entry) => entryRoot(entry, ctx.hubDir, ctx.bundled);

const GITHUB_RE = /^github:([\w.-]+)\/([\w.-]+)((?:\/[\w.-]+)*)(?:@(\w[\w./-]*))?$/;

function parseGithub(target) {
  const m = GITHUB_RE.exec(target);
  if (!m) throw new Error(`"${target}" is not a GitHub source. Write it as github:<owner>/<repo>[/<folder>][@<commit or branch>].`);
  const [, owner, repo, sub, ref] = m;
  return { owner, repo, subdir: sub.slice(1), ref, source: `github:${owner}/${repo}${sub}` };
}

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('git is not on PATH. Install git to install an extension from GitHub.');
    throw new Error(`git ${args[0]} failed: ${e.stderr?.trim() || e.message}`);
  }
}

function resolveRef(dir, ref) {
  for (const name of ref ? [`origin/${ref}`, ref] : ['origin/HEAD']) {
    try {
      return git(['rev-parse', '--verify', '--quiet', `${name}^{commit}`], dir);
    } catch {}
  }
  throw new Error(`${ref} is not a branch or a commit of the repo.`);
}

function checkout(dir, ref) {
  const sha = resolveRef(dir, ref);
  git(['checkout', '--quiet', '--detach', sha], dir);
  return sha;
}

const CLONE_PREFIX = '.clone-';
const STALE_CLONE_MS = 60 * 60_000;

// A run that was killed leaves its clone behind, and nothing else would delete it.
function dropStaleClones(base) {
  for (const name of fs.readdirSync(base).filter((n) => n.startsWith(CLONE_PREFIX))) {
    const dir = path.join(base, name);
    try {
      if (Date.now() - fs.statSync(dir).mtimeMs > STALE_CLONE_MS) fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}

// A partial clone with only the extension's folder checked out, because an extension can live in a big repo.
function cloneSource(ctx, src) {
  const base = path.join(ctx.hubDir, 'extensions');
  fs.mkdirSync(base, { recursive: true });
  dropStaleClones(base);
  const dir = fs.mkdtempSync(path.join(base, CLONE_PREFIX));
  try {
    git(['clone', '--quiet', '--filter=blob:none', '--no-checkout', `${ctx.githubBase}/${src.owner}/${src.repo}`, dir]);
    if (src.subdir) git(['sparse-checkout', 'set', src.subdir], dir);
    return { dir, sha: checkout(dir, ctx.at ?? src.ref) };
  } catch (e) {
    removeDir(dir);
    throw e;
  }
}

const REMOVE_TRIES = 25;
const REMOVE_WAIT_MS = 200;

// The retries outlast a dock add-on's server, which the board stops a moment after the add-on goes.
// They are a loop here because rmSync in Node 24 does not wait between its own `maxRetries`.
function removeDir(dir, tries = REMOVE_TRIES) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch (e) {
    if (tries > 1) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, REMOVE_WAIT_MS);
      return removeDir(dir, tries - 1);
    }
    console.log(`  Could not delete ${dir} (${e.code ?? e.message}). Delete it by hand.`);
    return false;
  }
}

// Install scripts are off: they would run code from the clone before anyone has looked at it.
function installDeps(ctx, root) {
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    return true;
  }
  if (!Object.keys(pkg?.dependencies ?? {}).length) return true;
  return report('Install dependencies', ctx.exec(`npm install --omit=dev --ignore-scripts --no-audit --no-fund --prefix "${root}"`));
}

const cloneOf = (ctx, entry) => path.resolve(git(['rev-parse', '--show-toplevel'], rootOf(ctx, entry)));
const short = (sha) => sha.slice(0, 7);

// The registered marketplace with the plugin's marketplace name, when it comes from another folder.
function marketplaceClash({ name, dir }, env, exec) {
  const res = exec('claude plugin marketplace list --json', env);
  if (!res.ok) return null;
  let list;
  try {
    list = JSON.parse(res.output);
  } catch {
    return null;
  }
  const same = Array.isArray(list) ? list.find((m) => m?.name === name) : undefined;
  if (!same || (typeof same.path === 'string' && isContained(same.path, dir) && isContained(dir, same.path))) return null;
  return `marketplace "${name}" is registered from ${same.path ?? same.repo ?? same.source}. Remove it with: claude plugin marketplace remove ${name}`;
}

function appBin(name, root) {
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
  const file = typeof pkg?.bin === 'string' ? pkg.name === name && pkg.bin : pkg?.bin?.[name];
  return typeof file === 'string' ? path.join(root, file) : null;
}

// A command that starts with one of the app's own bins runs that bin through node, because the bin is on
// PATH only when the app is installed on its own, not when it comes with the hub.
function appCommand(cmd, root) {
  const [name, ...rest] = cmd.split(' ');
  const file = appBin(name, root);
  return file ? [`"${process.execPath}"`, `"${file}"`, ...rest].join(' ') : cmd;
}

function pluginStep(ctx, plugin, step, root) {
  const configDir = ctx.configDir();
  const env = claudeEnv(configDir);
  console.log(`\n  Plugin ${plugin.id}\n  Config dir: ${configDir}\n`);
  if (!hasClaude(env, ctx.exec)) return false;
  if (plugin.custom && step !== 'uninstall') return report(plugin.custom, ctx.exec(appCommand(plugin.custom, root), env));
  const marketplace = plugin.was ? { dir: marketplaceDir(ctx.hubDir), name: HUB_MARKETPLACE } : plugin.marketplace;
  if (step === 'install') {
    const clash = marketplaceClash(marketplace, env, ctx.exec);
    if (clash) {
      console.log(`  Cannot register the plugin: ${clash}`);
      return false;
    }
  }
  const args = { marketplaceDir: marketplace.dir, marketplace: marketplace.name, pluginId: plugin.id, was: plugin.was, configDir, env, exec: ctx.exec };
  if (plugin.was && step === 'install') return installHubPlugin({ hubDir: ctx.hubDir, ...args });
  return { install: installPlugin, reinstall: reinstallPlugin, uninstall: uninstallPlugin }[step](args);
}

function readAddon(root, id) {
  const file = path.join(root, 'addon.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file}: ${e.code === 'ENOENT' ? 'not found' : e.message}`);
  }
  // Kanban's addon add --manifest checks the rest of the manifest.
  if (manifest?.kind !== 'addon' || !ID_RE.test(manifest.id ?? '')) {
    throw new Error(`${file}: an add-on manifest needs "kind": "addon" and an id of lowercase letters, digits and dashes`);
  }
  if (id && manifest.id !== id) throw new Error(`${file}: its id is ${manifest.id}, not ${id}`);
  return { manifest };
}

// Kanban's CLI writes the dock entry into the config dir's addons.json, and a running board picks it up.
// The manifest's id keys the entry, so an add again updates it.
function dockStep(ctx, id, ext, step, root, config) {
  const kanban = selectApps(config.apps, ctx.hubDir).apps.find((a) => a.id === 'kanban');
  if (!kanban) {
    console.log('  Kanban is off in the hub, so it has no dock to change.');
    return false;
  }
  const where = ctx.scope === 'session' ? ['--session', ctx.session] : ['--global', '--offline', ...(ctx.fromSessions ? ['--from-sessions'] : [])];
  const configDir = ctx.configDir();
  console.log(`\n  Dock add-on ${id}\n  Config dir: ${configDir}\n`);
  const [label, args] =
    step === 'uninstall'
      ? ['Take it out of Kanban', ['addon', 'rm', '--key', id, '--offline']]
      : [isTab(ext) ? 'Add it as a tab' : 'Put it on the dock', ['addon', 'add', '--manifest', root, ...where, ...ctx.params.flatMap((p) => ['--param', p])]];
  const kanbanRoot = appRoot(kanban, HUB_ROOT, require.resolve);
  const bin = appBin('claude-code-kanban', kanbanRoot);
  if (!bin) throw new Error(`${kanbanRoot} has no claude-code-kanban command.`);
  // With no shell: a --param value is text that a user typed.
  return report(label, ctx.execFile(process.execPath, [bin, ...args], claudeEnv(configDir)));
}

const isTab = (ext) => ext?.manifest.place === 'pane';

// A mod's JS runs in the page's own origin: in Kanban's it can read the terminal token and type into sessions.
function modCode({ manifest }) {
  const js = Object.keys(manifest.targets).filter((t) => manifest.targets[t].js?.length);
  return js.length ? [[`JS in ${js.join(', ')}`, `JS in ${js.join(', ')}`]] : [];
}

const extPluginStep = (ctx, _id, ext, step, root) => !ext?.plugin || pluginStep(ctx, ext.plugin, step, root);
const pluginCode = ({ plugin }) => (plugin ? [[`Claude Code plugin ${plugin.id}, in your sessions`, `plugin ${plugin.id}`]] : []);

// What a mod changes with no code of its own: a CSS-only mod has nothing in `code`.
function modLooks({ manifest }) {
  const css = Object.keys(manifest.targets).filter((t) => manifest.targets[t].css?.length);
  return [...(manifest.themes?.length ? ['a color theme'] : []), ...(css.length ? [`styles in ${css.join(', ')}`] : [])];
}

// A mod that brings only a plugin: the hub loads nothing of it, so a change needs a new session, not a restart.
const onlyPlugin = (ext) => !!ext?.plugin && !Object.keys(ext.manifest.targets).length && !ext.manifest.themes?.length;

// What differs between an app the hub runs (hub-app.json, with a plugin and a mod), a Kanban dock add-on
// (addon.json, put on the dock) and a mod (mod.json, with a plugin). The hub keeps add-ons in `addons` and
// mods in `mods`, because it runs every entry of `apps`.
const KINDS = {
  app: {
    list: 'apps',
    file: 'hub-app.json',
    read: readApp,
    step: extPluginStep,
    code: (ext) => [
      ['a server the hub starts', 'a server'],
      ...pluginCode(ext),
      ...(ext.modRoot ? modCode(readMod(ext.modRoot, ext.manifest.id)) : []),
    ],
    stepName: 'Plugin install',
    removeName: 'Plugin removal',
    unread: 'The plugin is not removed, because the manifest does not name it.',
    installed: () => RESTART,
    removed: () => RESTART,
    updated: (ext) =>
      `Restart it (Ctrl+R in the app launcher) to load app changes, and start a new Claude Code session to load plugin changes.${ext.modRoot ? ' Restart the hub to load changes of its mod.' : ''}`,
    noPlugin: 'no plugin',
  },
  addon: {
    list: 'addons',
    sessionScope: true,
    file: 'addon.json',
    read: readAddon,
    step: dockStep,
    code: (ext) => (ext.manifest.run ? [['a server Kanban starts', 'a server']] : []),
    stepName: 'Adding it to Kanban',
    removeName: 'Taking it out of Kanban',
    unread: 'It is taken out of Kanban by its id.',
    installed: (ext) => (isTab(ext) ? '  It is a tab of every session in that config dir.' : '  It is on the Kanban dock of every session in that config dir.'),
    removed: () => '  It is no longer in Kanban for that config dir.',
    installedHere: (ext) => `  It is ${isTab(ext) ? 'a tab' : 'on the Kanban dock'} of this session. In another session, run the same command there.`,
    updated: (_ext, entry) =>
      `Restart its server (Ctrl+R on its row in the app launcher) to load the new code.${entry.scope === 'session' ? ` If its addon.json changed, run ext install ${entry.id} --scope session in each session that has it.` : ''}`,
    noPlugin: 'dock add-on',
  },
  mod: {
    list: 'mods',
    file: 'mod.json',
    read: readMod,
    step: extPluginStep,
    code: (ext) => [...pluginCode(ext), ...modCode(ext)],
    stepName: 'Plugin install',
    removeName: 'Plugin removal',
    unread: 'The mod is removed by its id. A plugin that it brought stays.',
    installed: (ext) => (onlyPlugin(ext) ? '  Start a new Claude Code session to use it.' : RESTART),
    removed: (ext) => (onlyPlugin(ext) ? '  A Claude Code session that is open keeps it until you restart the session.' : RESTART),
    updated: (ext) =>
      onlyPlugin(ext)
        ? 'Start a new Claude Code session to load the changes.'
        : `Restart the hub to load the new code.${ext.plugin ? ' Start a new Claude Code session to load plugin changes.' : ''}`,
    noPlugin: 'mod',
  },
};

const kindName = (kind) => Object.keys(KINDS).find((k) => KINDS[k] === kind);

// For the launcher, which shows it before the user confirms. `code` is the list that `consent` prints.
function describe(kind, ext) {
  return {
    kind: kindName(kind),
    code: kind.code(ext).map(([l]) => l),
    looks: kind === KINDS.mod ? modLooks(ext) : [],
    theme: kind === KINDS.mod && !!ext.manifest.themes?.length,
    skills: !!ext.plugin,
    onlyPlugin: kind === KINDS.mod && onlyPlugin(ext),
    ...(kind === KINDS.addon && { manifest: ext.manifest }),
  };
}

function showPreview(about) {
  console.log(JSON.stringify(about));
  return true;
}

const kindOf = (root) => {
  if (fs.existsSync(path.join(root, 'mod.json'))) return KINDS.mod;
  return fs.existsSync(path.join(root, 'addon.json')) ? KINDS.addon : KINDS.app;
};

// The answer typed on the terminal, or null when there is no terminal to ask on. isatty, not
// process.stdin.isTTY: that getter opens a tty.ReadStream, which on macOS and Linux makes fd 0
// non-blocking, and readSync then throws EAGAIN.
function askTerminal(question) {
  if (!tty.isatty(0)) return null;
  process.stdout.write(question);
  const buf = Buffer.alloc(256);
  try {
    return buf.toString('utf8', 0, fs.readSync(0, buf, 0, buf.length, null)).trim();
  } catch {
    return null;
  }
}

// Code from a clone or a folder runs only when the user types yes, at install and at each update that
// moves it. An extension with no code, such as a CSS-only mod, does not ask.
function consent(ctx, { head, code, verb, update, refused }) {
  if (!code.length) return true;
  console.log(`\n  ${head}`);
  if (update) console.log(`  It runs with your rights: ${code.map(([, s]) => s).join(', ')}`);
  else console.log(`  It runs with your rights:\n${code.map(([l]) => `    ${l}`).join('\n')}`);
  if (ctx.yes) return true;
  const answer = (ctx.ask ?? askTerminal)(`  ${verb} it? [y/N] `);
  if (answer === null) {
    console.log(`\n  There is no terminal to ask on. Pass --yes to ${verb.toLowerCase()} it.`);
    return false;
  }
  if (/^y(es)?$/i.test(answer)) return true;
  console.log(`\n  ${refused}`);
  return false;
}

const askInstall = (ctx, id, kind, ext, from) =>
  consent(ctx, { head: `${id} from ${from}`, code: kind.code(ext), verb: 'Install', refused: `${id} is not installed.` });

// An id the hub runs gets its plugin installed. A folder is added to the hub, with its plugin, unless the
// hub already runs it from there; then only the plugin is installed. A bare name is an extension the hub ships
// or the registry lists before it is a folder, so a folder in the current dir never takes its place.
function install(ctx, target) {
  if (!target) throw new Error(USAGE);
  const { file, config } = readConfig(ctx.hubDir);
  if (ctx.at && !target.startsWith('github:')) throw new Error('--at is for a github: source only.');
  if (target.startsWith('github:')) return installGithub(ctx, target, file, config);
  if (/^(npm|https?):/.test(target)) throw new Error('Only a registry name, a github: source or a local folder installs. ext --help shows the forms.');
  const app = selectApps(config.apps, ctx.hubDir).apps.find((a) => a.id === target);
  const [entry, kind] = extEntries(config).find(([e, k]) => k !== KINDS.app && e.id === target && e.source !== 'bundled') ?? [];
  const feature = readFeature(target, ctx.features);
  if (app || entry || feature) checkScope(ctx, target, app ? KINDS.app : kind, entry);
  if (ctx.preview && entry) throw new Error(`${target} is already in the hub.`);
  if (app) return installAppPlugin(ctx, app);
  if (entry) {
    if (!installAgain(ctx, kind, entry, file, config)) return false;
    console.log(`\n  ${target} is already in the hub.`);
    return true;
  }
  if (feature) return setFeature(ctx, feature, true, file, config);
  const bundled = bundledRoot(target, ctx.bundled);
  if (bundled) return installBundled(ctx, target, bundled, file, config);
  if (ID_RE.test(target)) {
    const listed = findListed(ctx, target);
    if (listed) return installRegistry(ctx, listed, file, config);
  }
  return installFolder(ctx, target, file, config);
}

// A feature is code the hub ships, off by default: `ext install` checks what it needs and merges its
// `config` into config.json; `ext remove` sets `enabled: false` in each of those keys and keeps the rest.
const FEATURES = path.join(HUB_ROOT, 'features');
const TOOL_CHECKS = {
  'voice.hex': () => !!require('./voice/hex').hexExe(),
};
const OS_NAMES = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };

function readFeature(id, features = FEATURES) {
  if (!ID_RE.test(id ?? '')) return null;
  const file = path.join(features, id, 'feature.json');
  if (!fs.existsSync(file)) return null;
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (manifest.kind !== 'feature' || manifest.id !== id || typeof manifest.config !== 'object') {
    throw new Error(`${file}: a feature manifest needs "kind": "feature", the id ${id} and a config object`);
  }
  return manifest;
}

function setFeature(ctx, feature, on, file, config) {
  const { id, title = id, requires = {} } = feature;
  const notes = [];
  if (on) {
    // The hub ships the feature, so its hub version is this one.
    checkRequires(ctx, { id, requires: { ...requires, hub: undefined } }, config);
    const platform = ctx.platform ?? process.platform;
    if (requires.os && !requires.os.includes(platform)) {
      throw new Error(`Cannot use ${id}: it runs on ${requires.os.map((o) => OS_NAMES[o] ?? o).join(' or ')} only.`);
    }
    const checks = { ...TOOL_CHECKS, ...ctx.toolChecks };
    const absent = (requires.tools ?? []).filter((t) => !checks[t.check]?.());
    const named = (t) => (t.url ? `${t.name} (${t.url})` : t.name);
    const missing = absent.filter((t) => !t.optional);
    if (missing.length) throw new Error(`Cannot use ${id}: install ${missing.map(named).join(' and ')} first.`);
    for (const t of absent.filter((t) => t.optional)) notes.push(`${named(t)} is not installed. ${t.without ?? ''}`.trimEnd());
  }
  if (ctx.preview) return showPreview({ kind: 'feature', code: [], looks: [], notes });
  for (const n of notes) console.log(`\n  ${n}`);
  const next = { ...config };
  for (const [key, value] of Object.entries(feature.config)) {
    next[key] = on ? { ...config[key], ...value } : { ...config[key], enabled: false };
  }
  writeConfigFile(file, next);
  console.log(`\n  ${title} is ${on ? 'on' : 'off'}.\n${RESTART}`);
  return true;
}

// fetch is async and ext runs synchronously, so a child node reads the index.
const FETCH =
  'fetch(process.argv[1]).then(async (r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); process.stdout.write(await r.text()); })' +
  '.catch((e) => { process.stderr.write(e.cause?.message ?? e.message); process.exitCode = 1; })';

function readRegistry(where) {
  let text;
  try {
    text = /^https?:/.test(where)
      ? execFileSync(process.execPath, ['-e', FETCH, where], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 })
      : fs.readFileSync(where, 'utf8');
  } catch (e) {
    throw new Error(`Cannot read the registry ${where}: ${e.stderr?.trim() || e.message}`);
  }
  let list;
  try {
    list = JSON.parse(text).extensions;
  } catch {}
  if (!Array.isArray(list)) throw new Error(`The registry ${where} has no extensions list.`);
  return list;
}

function findListed(ctx, name) {
  const isFolder = fs.existsSync(name);
  let list;
  try {
    list = readRegistry(ctx.registry);
  } catch (e) {
    throw isFolder ? new Error(`${e.message}\n  To install the folder ${name}, run: ext install ./${name}`) : e;
  }
  const found = list.find((x) => x?.id === name);
  if (!found && !isFolder) throw new Error(`"${name}" is not an app the hub runs, a folder, or an extension in the registry ${ctx.registry}.`);
  return found;
}

const listedTarget = (listed) => (listed.pinned ? `${listed.source}@${listed.sha}` : listed.source);

// The entry keeps the GitHub source, not the name, so a later change to the registry does not move an installed extension.
function installRegistry(ctx, found, file, config) {
  const name = found.id;
  const target = listedTarget(found);
  console.log(`  ${name}: ${target}, from the registry`);
  return installGithub(ctx, target, file, config, name);
}

// The entry the hub has for the id when `same` accepts it; throws when the id is built-in or taken.
function claimId(ctx, id, config, file, kind, same) {
  if (APPS.some((a) => a.id === id)) throw new Error(`Cannot install ${id}: it is the id of a built-in app.`);
  const [entry, k] = allEntries(config).find(([e]) => e?.id === id) ?? [];
  const ours = entry && isExt(entry) && k === kind && same(entry);
  if (entry && !ours) throw new Error(`Cannot install ${id}: ${file} already has an entry for it.`);
  if (entry && ctx.preview) throw new Error(`${id} is already in the hub.`);
  checkScope(ctx, id, kind, entry);
  return entry;
}

const installedText = (ctx, kind, ext) => (ctx.scope === 'session' ? kind.installedHere : kind.installed)(ext);

// The install step of an extension the hub has. A move to every session also drops the entry's session scope.
function installAgain(ctx, kind, entry, file, config) {
  const root = rootOf(ctx, entry);
  if (!kind.step(ctx, entry.id, kind.read(root, entry.id), 'install', root, config)) return false;
  if (ctx.scope === 'global' && entry.scope) {
    const { scope: _scope, ...shared } = entry;
    writeConfigFile(file, withList(config, kind, (list) => list.map((e) => (e === entry ? shared : e))));
  }
  return true;
}

// Runs the install step, then adds the entry. Returns false with nothing written when the step fails.
function addExtension(ctx, root, file, config, fields, kind) {
  const ext = kind.read(root);
  const { id } = ext.manifest;
  if (!kind.step(ctx, id, ext, 'install', root, config)) {
    console.log(`\n  ${kind.stepName} failed, so ${id} is not added. See the errors above.`);
    return false;
  }
  writeConfigFile(file, withList(config, kind, (list) => [...list, { id, ...fields, ...(ctx.scope === 'session' && { scope: 'session' }) }]));
  return true;
}

function installGithub(ctx, target, file, config, name) {
  const src = parseGithub(target);
  const { dir, sha } = cloneSource(ctx, src);
  let id;
  let kind;
  let ext;
  try {
    const extDir = path.join(dir, src.subdir);
    kind = kindOf(extDir);
    ext = kind.read(extDir);
    id = ext.manifest.id;
    if (name && id !== name) throw new Error(`The registry lists ${name} at ${src.source}, but its ${kind.file} has the id ${id}.`);
    const entry = claimId(ctx, id, config, file, kind, (e) => e.source === src.source);
    if (entry) {
      removeDir(dir);
      if (!installAgain(ctx, kind, entry, file, config)) return false;
      console.log(`\n  ${id} is already in the hub, at ${short(entry.sha ?? '')}. ext update ${id} gets the latest code.`);
      return true;
    }
    checkRequires(ctx, ext.manifest, config);
    if (ctx.preview) {
      removeDir(dir);
      return showPreview({ ...describe(kind, ext), source: src.source, target, sha });
    }
    if (!askInstall(ctx, id, kind, ext, `${src.source} at ${short(sha)}`)) {
      removeDir(dir);
      return false;
    }
  } catch (e) {
    removeDir(dir);
    throw e;
  }
  const clone = clonePath(ctx.hubDir, id);
  if (fs.existsSync(clone) && !removeDir(clone)) {
    removeDir(dir);
    return false;
  }
  fs.renameSync(dir, clone);
  const root = path.join(clone, src.subdir);
  const rel = path.relative(ctx.hubDir, root).replaceAll('\\', '/');
  const fields = { path: rel, source: src.source, ...(src.ref && { ref: src.ref }), sha };
  if (!installDeps(ctx, root) || !addExtension(ctx, root, file, config, fields, kind)) {
    removeDir(clone);
    return false;
  }
  console.log(`\n  Installed ${id} from ${src.source} at ${short(sha)}.\n${installedText(ctx, kind, ext)}`);
  return true;
}

function installBundled(ctx, id, root, file, config) {
  const kind = kindOf(root);
  const ext = kind.read(root, id);
  const entry = claimId(ctx, id, config, file, kind, (e) => e.source === 'bundled');
  checkRequires(ctx, ext.manifest, config);
  if (entry) {
    if (!installAgain(ctx, kind, entry, file, config)) return false;
    console.log(`\n  ${id} is already in the hub.`);
    return true;
  }
  if (ctx.preview) return showPreview({ ...describe(kind, ext), source: 'bundled' });
  if (!addExtension(ctx, root, file, config, { source: 'bundled' }, kind)) return false;
  console.log(`\n  Installed ${id}, which ships with the hub.\n${installedText(ctx, kind, ext)}`);
  return true;
}

function installAppPlugin(ctx, app) {
  const { root, plugin: p } = appPlugin(app);
  if (!p) throw new Error(`${app.id} ships no plugin.`);
  if (ctx.preview) return showPreview({ kind: 'plugin', code: pluginCode({ plugin: p }).map(([l]) => l), looks: [], skills: true });
  return pluginStep(ctx, p, 'install', root);
}

function installFolder(ctx, target, file, config) {
  let root;
  try {
    root = fs.realpathSync.native(path.resolve(target));
  } catch {
    throw new Error(`"${target}" is not an app the hub runs, and no folder has that name.`);
  }
  const kind = kindOf(root);
  const ext = kind.read(root);
  const { id } = ext.manifest;
  const entry = claimId(ctx, id, config, file, kind, (e) => rootOf(ctx, e) === root);
  checkRequires(ctx, ext.manifest, config);
  if (entry) {
    if (!installAgain(ctx, kind, entry, file, config)) {
      console.log(`\n  ${kind.stepName} failed. See the errors above.`);
      return false;
    }
    console.log(`\n  ${id} is already in the hub.`);
    return true;
  }
  const linked = root.replaceAll('\\', '/');
  if (ctx.preview) return showPreview({ ...describe(kind, ext), source: linked });
  if (!askInstall(ctx, id, kind, ext, linked)) return false;
  if (!addExtension(ctx, root, file, config, { path: linked, source: 'local' }, kind)) return false;
  console.log(`\n  Linked ${id} to ${linked}.\n${installedText(ctx, kind, ext)}`);
  return true;
}

function list(ctx) {
  const { config } = readConfig(ctx.hubDir);
  const entries = extEntries(config);
  if (!entries.length) {
    console.log('  No extensions.');
    return true;
  }
  const check = pluginChecker(ctx.configDir());
  for (const [e, kind] of entries) {
    const where = e.source === 'local' ? `local ${e.path}` : [e.source, e.ref, e.sha && short(e.sha)].filter(Boolean).join(' ');
    let plugin = e.scope === 'session' ? `${kind.noPlugin}, in single sessions` : kind.noPlugin;
    try {
      const p = kind.read(rootOf(ctx, e), e.id).plugin;
      if (p) plugin = `${p.id} ${check(p).state}`;
    } catch (err) {
      plugin = err.message;
    }
    console.log(`  ${e.id}  ${where}  ${plugin}`);
  }
  return true;
}

// A GitHub extension moves to the tip of its ref, or of the default branch, and goes back when the new code fails.
function update(ctx, id) {
  const { file, config } = readConfig(ctx.hubDir);
  const [entry, kind] = managedEntry(config, id, 'update');
  const root = rootOf(ctx, entry);
  let sha;
  let ext;
  if (isGithub(entry)) {
    const clone = cloneOf(ctx, entry);
    const was = git(['rev-parse', 'HEAD'], clone);
    git(['fetch', '--quiet', 'origin'], clone);
    sha = checkout(clone, entry.ref);
    const back = () => was !== sha && checkout(clone, was);
    let allowed = true;
    try {
      ext = kind.read(root, id);
      checkRequires(ctx, ext.manifest, config);
      if (sha !== was) {
        const n = git(['rev-list', '--count', `${was}..${sha}`], clone);
        const head = `${id} ${short(was)} -> ${short(sha)} (${n} commit${n === '1' ? '' : 's'})`;
        allowed = consent(ctx, { head, code: kind.code(ext), verb: 'Update', update: true, refused: `${id} keeps the code it had.` });
      }
    } catch (e) {
      back();
      throw e;
    }
    if (!allowed || !installDeps(ctx, root)) {
      back();
      return false;
    }
  } else {
    ext = kind.read(root, id);
    checkRequires(ctx, ext.manifest, config);
  }
  // A session's dock entry stays as it is: `addon add` would also put the add-on in a session that does not have it.
  if (entry.scope !== 'session' && !kind.step(ctx, id, ext, 'reinstall', root, config)) return false;
  if (sha && sha !== entry.sha) writeConfigFile(file, withList(config, kind, (list) => list.map((e) => (e === entry ? { ...e, sha } : e))));
  const at = sha ? ` to ${short(sha)}` : '';
  console.log(`\n  Updated ${id}${at}. ${kind.updated(ext, entry)}`);
  return true;
}

function remove(ctx, id) {
  const { file, config } = readConfig(ctx.hubDir);
  const feature = readFeature(id, ctx.features);
  if (feature) return setFeature(ctx, feature, false, file, config);
  if (APPS.some((a) => a.id === id)) return removeAppPlugin(ctx, id, config);
  const [entry, kind] = managedEntry(config, id, 'be removed');
  const root = rootOf(ctx, entry);
  let ext = null;
  try {
    ext = kind.read(root, id);
  } catch (e) {
    console.log(`  ${e.message}\n  ${kind.unread}`);
  }
  if (!kind.step(ctx, id, ext, 'uninstall', root, config)) {
    console.log(`\n  ${kind.removeName} failed, so ${id} keeps its entry. See the errors above.`);
    return false;
  }
  const extensions = path.join(ctx.hubDir, 'extensions');
  const clone = isGithub(entry) ? clonePath(ctx.hubDir, id) : null;
  writeConfigFile(file, withList(config, kind, (list) => list.filter((e) => e !== entry)));
  if (clone && isContained(clone, extensions) && fs.existsSync(clone)) {
    if (removeDir(clone)) console.log(`\n  Removed ${id} and its clone.\n${kind.removed(ext)}`);
    return true;
  }
  const kept = entry.path ? ` ${entry.path} is left in place.` : '';
  console.log(`\n  Removed ${id}.${kept}\n${kind.removed(ext)}`);
  return true;
}

// The plugin of an app that is off can still be in a config dir, so this finds the app then too.
function removeAppPlugin(ctx, id, config) {
  const app = selectApps(config.apps, ctx.hubDir, { includeOff: true }).apps.find((a) => a.id === id);
  const { root, plugin } = appPlugin(app);
  if (!plugin) throw new Error(`${id} is a built-in app with no plugin, so there is nothing to remove.`);
  if (!pluginStep(ctx, plugin, 'uninstall', root)) return false;
  console.log(`\n  Removed the plugin of ${id} from this config dir. The app stays in the hub. To put the plugin back: ext install ${id}`);
  if (!app.optionalPlugin) console.log(`  ${id} needs its plugin, so the hub offers it again. To keep it off, install it and disable it with /plugin in Claude Code.`);
  return true;
}

// What `ext remove <id>` takes away, read from the installed copy. Null when ext did not add the id.
// A copy that cannot be read gives an empty list, because it can still be removed.
function installedExtension(config, hubDir, id, bundled = BUNDLED) {
  const [entry, kind] = extEntries(config).find(([e]) => e.id === id) ?? [];
  if (!entry) return null;
  const clone = isGithub(entry) ? clonePath(hubDir, id) : null;
  try {
    const ext = kind.read(entryRoot(entry, hubDir, bundled), id);
    return { entry, clone, name: ext.manifest.name ?? ext.manifest.title ?? id, tagline: ext.manifest.listing?.tagline ?? null, ...describe(kind, ext) };
  } catch {
    return { entry, clone, name: id, tagline: null, kind: kindName(kind), code: [], looks: [], theme: false, skills: false };
  }
}

function appPlugin(app) {
  const root = appRoot(app, HUB_ROOT, require.resolve);
  return { root, plugin: hubMarketPlugin(app, readApp(root, app.id).plugin) };
}

// For --install: the plugins of the enabled built-in apps. Extensions install theirs with ext install.
function installBuiltInPlugins(ctx) {
  const full = { exec: run, ...ctx };
  let ok = true;
  let config;
  try {
    ({ config } = readConfig(full.hubDir));
  } catch (e) {
    console.error(`  ${e.message}`);
    return false;
  }
  for (const app of selectApps(config.apps, full.hubDir).apps.filter((a) => APPS.some((b) => b.id === a.id))) {
    try {
      const { root, plugin: p } = appPlugin(app);
      if (p) ok = pluginStep(full, p, 'install', root) && ok;
    } catch (e) {
      console.error(`  ${e.message}`);
      ok = false;
    }
  }
  return ok;
}

const COMMANDS = { install, list, update, remove };

const PARAM_RE = /^[A-Za-z][\w-]*=./s;

function readParams(ctx, name, params = []) {
  ctx.params = params;
  if (!params.length) return;
  if (name !== 'install') throw new Error('--param is for ext install only.');
  const bad = params.find((p) => !PARAM_RE.test(p));
  if (bad) throw new Error(`--param takes <name>=<value>, not "${bad}".`);
}

function readScope(ctx, name, { scope = 'global', session, dir, 'from-sessions': fromSessions = false }) {
  if (scope !== 'global' && scope !== 'session') throw new Error(`--scope is global or session, not "${scope}".`);
  if (scope === 'session' && name !== 'install') throw new Error('--scope is for ext install only.');
  if (session && scope !== 'session') throw new Error('--session needs --scope session.');
  if (fromSessions && (scope !== 'global' || name !== 'install')) throw new Error('--from-sessions is for ext install --scope global.');
  ctx.scope = scope;
  ctx.fromSessions = fromSessions;
  if (scope === 'global') return;
  if (dir) throw new Error('--dir does not go with --scope session: the session is on its own config dir.');
  ctx.session = session ?? (process.env.PREVIEW_SESSION || process.env.CLAUDE_CODE_SESSION_ID);
  if (!ctx.session) throw new Error('--scope session needs a session. Run it in a Claude Code session, or name one with --session <id>.');
  if (!/^[\w-]+$/.test(ctx.session)) throw new Error(`"${ctx.session}" is not a session id.`);
}

function readInstallFlags(ctx, name, { preview = false, at }) {
  if ((preview || at) && name !== 'install') throw new Error('--preview and --at are for ext install only.');
  if (at && !/^[0-9a-f]{40}$/.test(at)) throw new Error('--at takes a full commit sha.');
  Object.assign(ctx, { preview, at });
}

// ctx: {hubDir, configDir: () => dir for plugin steps, hubVersion, nodeVersion?, exec?, githubBase?, registry?: URL or file}.
function runExt(argv, ctx) {
  const registry = process.env.CLAUDE_HUB_REGISTRY || REGISTRY;
  const full = { nodeVersion: process.versions.node, exec: run, execFile: runFile, githubBase: 'https://github.com', registry, bundled: BUNDLED, ...ctx };
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { dir: { type: 'string' }, 'hub-dir': { type: 'string' }, yes: { type: 'boolean' }, scope: { type: 'string' }, session: { type: 'string' }, 'from-sessions': { type: 'boolean' }, param: { type: 'string', multiple: true }, preview: { type: 'boolean' }, at: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    });
  } catch (e) {
    console.error(`${e.message}\n\n${USAGE}`);
    return false;
  }
  full.yes = parsed.values.yes === true;
  const [name, target] = parsed.positionals;
  const command = COMMANDS[name];
  if (!command || parsed.values.help) {
    console.log(USAGE);
    return !!parsed.values.help;
  }
  try {
    readScope(full, name, parsed.values);
    readParams(full, name, parsed.values.param);
    readInstallFlags(full, name, parsed.values);
    return command(full, target, parsed.values);
  } catch (e) {
    console.error(`  ${e.message}`);
    return false;
  }
}

module.exports = { runExt, extEntries, installBuiltInPlugins, installedExtension, listedTarget, parseGithub, readAddon, readFeature, FEATURES, REGISTRY, USAGE };
