import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
export const STORE = path.join(CONFIG_DIR, 'hub-projects', 'projects.json');

export function hasPlugin(name) {
  try {
    const { plugins } = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'plugins', 'installed_plugins.json'), 'utf8'));
    return Object.entries(plugins).some(([id, installs]) => id.startsWith(`${name}@`) && installs.some((i) => i.scope === 'user'));
  } catch {
    return false;
  }
}

export function readProjects() {
  let text;
  try {
    text = fs.readFileSync(STORE, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  return JSON.parse(text).projects;
}

// Every session of the config dir changes the same file. A lock older than a few seconds is left from a dead process.
function locked(fn) {
  const lock = `${STORE}.lock`;
  fs.mkdirSync(path.dirname(STORE), { recursive: true });
  const giveUpAt = Date.now() + 1000;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (e) {
      // Windows answers EPERM while another process removes the folder.
      if (e.code !== 'EEXIST' && e.code !== 'EPERM') throw e;
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 5000) fs.rmSync(lock, { recursive: true, force: true });
      else if (Date.now() > giveUpAt) throw new Error(`${STORE} is locked by another session. Try again.`);
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

function writeProjects(projects) {
  const tmp = `${STORE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, projects }, null, 2)}\n`);
  fs.renameSync(tmp, STORE);
}

export const updateProject = (id, change) =>
  locked(() => {
    const projects = readProjects();
    let p = projects.find((x) => x.id === id);
    if (!p) projects.push((p = { id }));
    change(p);
    writeProjects(projects);
    return p;
  });

function transcriptOf(session) {
  const root = path.join(CONFIG_DIR, 'projects');
  const dirs = fs.existsSync(root) ? fs.readdirSync(root) : [];
  return dirs.map((d) => path.join(root, d, `${session}.jsonl`)).find((f) => fs.existsSync(f));
}

// The title Kanban shows. It stays a buffer, because a long session's transcript can pass Node's string limit.
export function titleOf(session) {
  const file = transcriptOf(session);
  if (!file) return '';
  const text = fs.readFileSync(file);
  for (const [type, key] of [['custom-title', 'customTitle'], ['ai-title', 'aiTitle'], ['agent-name', 'agentName']]) {
    const at = text.lastIndexOf(`{"type":"${type}"`);
    if (at < 0) continue;
    const end = text.indexOf('\n', at);
    try {
      const title = JSON.parse(text.toString('utf8', at, end < 0 ? text.length : end))[key];
      if (title && !title.startsWith('<')) return title;
    } catch {}
  }
  return '';
}

// The folder the session started in. The Bash tool's own folder moves with each `cd`.
export function folderOf(session) {
  const file = transcriptOf(session);
  if (!file) return process.cwd();
  const head = Buffer.alloc(262_144);
  const fd = fs.openSync(file);
  const size = fs.readSync(fd, head);
  fs.closeSync(fd);
  const cwd = head.toString('utf8', 0, size).match(/"cwd":("(?:[^"\\]|\\.)*")/)?.[1];
  return cwd ? JSON.parse(cwd) : process.cwd();
}

// `earlier` holds the leads that `board` still has to clear away, because workers and links stay with a session id.
export function setLead(p, session) {
  p.earlier = [...new Set([...(p.earlier ?? []), p.lead])].filter((id) => id && id !== session);
  p.lead = session;
}

export const slugOf = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

export const notesOf = (p) => path.join(p.pad, 'project.md');

// Kanban can still have a link to the manifest that the vault's folder had as a scratchpad.
export const manifestOf = (p) => path.join(p.pad, 'scratchpad.json');

export const leadText = (p) =>
  `The user made this session the lead of the project "${p.name}". Its vault: ${p.pad}, with project.md as the first page. Load the hub-projects:lead-project skill before your first reply: it says how a lead works.`;
