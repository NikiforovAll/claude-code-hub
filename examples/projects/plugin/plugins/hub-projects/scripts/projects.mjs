import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { folderOf, hasPlugin, leadText, manifestOf, notesOf, readProjects, setLead, slugOf, titleOf, updateProject } from './store.mjs';

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const [cmd, ...rest] = process.argv.slice(2);
const session = process.env.CLAUDE_CODE_SESSION_ID || undefined;
const projects = readProjects();
const led = projects.find((p) => p.lead === session);

// HUB_CLI and CCK_CLI name a script to run with Node. Else the command on PATH, which on
// Windows can be a .cmd shim that Node runs only through a shell.
function run(command, script, args, env = process.env, timeout = 15_000) {
  const shell = process.platform === 'win32' && !script;
  if (shell && args.some((a) => /["%\r\n]/.test(a))) throw new Error(`cannot pass ${args.join(' ')} to the Windows shell`);
  let [file, argv] = script ? [process.execPath, [script, ...args]] : [command, args];
  if (shell) [file, argv] = [[file, ...args.map((a) => `"${a}"`)].join(' '), []];
  try {
    return execFileSync(file, argv, { encoding: 'utf8', shell, env, timeout, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    const output = String(e.stderr || e.stdout || e.message).trim();
    const error = Object.assign(new Error(`${command} ${args.join(' ')}: ${output}`), { output });
    error.retry = e.code === 'ETIMEDOUT' || /Cannot reach cck server/.test(e.stderr);
    throw error;
  }
}
const onPath = (command) =>
  (process.env.PATH ?? '').split(path.delimiter).some((dir) => ['', '.cmd', '.exe'].some((ext) => fs.existsSync(path.join(dir, command + ext))));
// npm puts no command on PATH for a dependency, so a hub install alone leaves Kanban's CLI to npx.
const viaNpx = !process.env.CCK_CLI && !onPath('claude-code-kanban');
const kanbanAs = (env, ...args) =>
  viaNpx ? run('npx', undefined, ['--yes', 'claude-code-kanban', ...args], env, 60_000) : run('claude-code-kanban', process.env.CCK_CLI, args, env);
const kanban = (...args) => kanbanAs(process.env, ...args);
// An install clones the extension and adds its plugin.
const hub = (...args) => run('claude-code-hub', process.env.HUB_CLI, args, process.env, 100_000);

function ensureVault(p) {
  const today = new Date().toLocaleDateString('sv');
  const files = {
    [path.join(p.pad, '.obsidian', 'app.json')]: '{}\n',
    [notesOf(p)]: `---\ntype: project\ndescription: The first page, with what the project is and where it stands\nupdated: ${today}\n---\n\n# ${p.name}\n`,
  };
  for (const [file, text] of Object.entries(files)) {
    if (fs.existsSync(file)) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

const titleName = () => titleOf(session).replace(/["%\s]+/g, ' ').trim().slice(0, 60).trim();

function promote(given, takeOver) {
  if (!session) fail('Run this in a Claude Code session.');
  const name = given || led?.name || titleName();
  const id = slugOf(name);
  if (!given && !id) fail('This session has no title to use as the project name. Pick a short name from the conversation, run promote "<name>", and tell the user the name.');
  if (!id || name.length > 60 || /["%\r\n]/.test(name)) fail('Give a name of 1 to 60 characters with Latin letters or digits, without " or %: promote <name>');
  if (led && led.id !== id) fail(`This session already leads "${led.name}". End that first: demote`);
  const pad = path.join(folderOf(session), '_scratchpads', id, 'knowledge');
  const known = projects.find((x) => x.id === id);
  if (known && !led && !takeOver) {
    if (known.lead) fail(`"${known.name}" already has a lead, session ${known.lead}. Its vault is ${known.pad}. Ask the user, then add --take-over or give another name.`);
    if (known.pad !== pad) fail(`"${known.name}" is a project in another folder, with the vault ${known.pad}. Ask the user, then add --take-over to lead that one, or give another name.`);
  }
  const p = known ?? { id, name, pad };
  ensureVault(p);
  updateProject(id, (x) => {
    Object.assign(x, { name: p.name, pad: p.pad });
    setLead(x, session);
  });
  console.log(leadText(p));
}

function workersOf(lead, placed) {
  const own = { ...process.env, CLAUDE_CODE_SESSION_ID: lead };
  const dispatches = (...args) => JSON.parse(kanbanAs(own, 'dispatch', 'list', ...args, '--json'));
  const { stopped, total } = dispatches('--stopped', '--since', '104w', '--limit', '500');
  const inGroup = new Set(placed.map((m) => m.ref));
  return {
    ids: new Set([
      ...placed.filter((m) => m.parent === lead).map((m) => m.ref),
      ...[...dispatches(), ...stopped].filter((d) => d.child && d.parent === lead && !inGroup.has(d.session)).map((d) => d.session),
    ]),
    cut: total > stopped.length ? total - stopped.length : 0,
  };
}

// A session that left this project can lead another one now: its pin and workers belong to that project.
const leadsOther = (p, id) => projects.some((x) => x.id !== p.id && x.lead === id);

function showVault(p) {
  const { session: own, project, global } = JSON.parse(kanban('addon', 'list', '--session', session, '--json'));
  const addon = [...own, ...project, ...global].find((a) => a.key === 'hubsidian');
  const vault = `vault=${p.pad}`;
  if (addon) return kanban('addon', 'set', addon.id, vault, '--session', session);
  const install = ['ext', 'install', 'hubsidian', '--scope', 'session', '--session', session, '--set'];
  const missing = `this session has no Hubsidian to show the vault. To install it, run: claude-code-hub ${install.join(' ')} "${vault}"`;
  // The hub asks only for its first install, so without this check a config dir would get the plugin with no question.
  if (!hasPlugin('hubsidian')) throw new Error(missing);
  try {
    hub(...install, vault);
  } catch (e) {
    throw new Error(`${missing}\n${e.output ?? e.message}`);
  }
}

const unmark = (p, id) => {
  for (const file of [manifestOf(p), notesOf(p)]) kanban('doc', 'unlink', file, '--session', id);
  if (!leadsOther(p, id)) kanban('session', 'pin', id, '--unpin');
};

// Pins the lead and links the first page of its vault: a session with that link gets the crown.
// Then it takes the place of the earlier leads: their group, when the user put them in one, and their workers.
function board() {
  const p = led || fail('This session leads no project.');
  const missed = [];
  const again = new Set();
  const attempt = (step, old) => {
    try {
      step();
    } catch (e) {
      if (e.retry && old) again.add(old);
      missed.push(e.message);
    }
  };
  const earlier = p.earlier ?? [];
  try {
    kanban('session', 'pin', session, '--sticky');
    kanban('doc', 'link', notesOf(p), '--session', session);
    attempt(() => kanban('doc', 'unlink', manifestOf(p), '--session', session));
    const placed = earlier.length
      ? JSON.parse(kanban('group', 'list', '--all', '--json')).groups.flatMap((g) => g.members.filter((m) => m.type === 'session').map((m) => ({ ...m, group: g.id })))
      : [];
    const groupOf = (id) => placed.find((m) => m.ref === id)?.group;
    const place = groupOf(session) ? undefined : earlier.filter((id) => !leadsOther(p, id)).map(groupOf).findLast(Boolean);
    if (place) attempt(() => kanban('session', 'group', session, place));
    for (const old of earlier) {
      if (leadsOther(p, old)) {
        attempt(() => unmark(p, old), old);
        continue;
      }
      const { ids, cut } = workersOf(old, placed);
      if (cut) missed.push(`${cut} older stopped workers of ${old}`);
      ids.delete(session);
      for (const [i, id] of [...ids].entries()) {
        try {
          kanban('session', 'group', id, '--parent', session);
        } catch (e) {
          // Kanban can change the parent of a session only inside a group.
          if (e.message.includes('is in no group')) {
            missed.push(`${ids.size - i} worker(s) still show under the earlier session ${old}, because this session is in no group. They work as before.`);
            break;
          }
          if (e.retry) again.add(old);
          missed.push(e.message);
        }
      }
      attempt(() => unmark(p, old), old);
    }
  } catch (e) {
    fail(e.message);
  }
  updateProject(p.id, (x) => {
    x.earlier = (x.earlier ?? []).filter((id) => again.has(id) || !earlier.includes(id));
  });
  attempt(() => showVault(p));
  if (again.size) missed.push('Kanban did not answer in time. Run `board` again to finish.');
  console.log([`"${p.name}" is on the board, with this session as its lead.`, ...missed.map((m) => `Not done: ${m}`)].join('\n'));
}

function demote() {
  const p = led || fail('This session leads no project.');
  updateProject(p.id, (x) => setLead(x, null));
  let note = '';
  try {
    for (const id of [session, ...(p.earlier ?? [])]) unmark(p, id);
  } catch (e) {
    note = `\nThe board may still mark it as the lead. ${e.message}`;
  }
  console.log(`This session no longer leads "${p.name}". Ignore the earlier lead instructions. The vault stays in ${p.pad}, and its sessions stay where they are. To undo this, promote it again with the name "${p.name}".${note}`);
}

if (cmd === 'promote') promote(rest.filter((a) => a !== '--take-over').join(' ').trim(), rest.includes('--take-over'));
else if (cmd === 'demote') demote();
else if (cmd === 'board') board();
else if (cmd === 'list') console.log(JSON.stringify(projects, null, 2));
else fail('Usage: projects.mjs promote [name] [--take-over] | board | demote | list');
