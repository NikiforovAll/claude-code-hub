'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const SCRIPTS = path.join(__dirname, '../plugin/plugins/hub-projects/scripts');

// Answers the reads with one hand-placed worker of session a and one dispatched, and logs the writes.
const FAKE_CCK = `
const args = process.argv.slice(2).join(' ');
if (args.startsWith('group list')) console.log(JSON.stringify({ groups: [{ id: 'g1', members: [{ type: 'session', ref: 'a' }, { type: 'session', ref: 'w1', parent: 'a' }, { type: 'session', ref: 'moved' }] }] }));
else if (args.includes('--stopped')) console.log(JSON.stringify({ total: 1, stopped: [{ session: 'gone', parent: 'a', child: true }] }));
else if (args.startsWith('dispatch list')) console.log(JSON.stringify([{ session: 'w2', parent: 'a', child: true }, { session: 'moved', parent: 'a', child: true }, { session: 'b', parent: 'a', child: true }]));
else if (args.includes('gone')) process.exit(1);
else if (process.env.CCK_DOWN && args.startsWith('doc unlink')) {
  console.error('Cannot reach cck server');
  process.exit(1);
}
else {
  require('node:fs').appendFileSync(process.env.CCK_LOG, args + '\\n');
}
`;

const FAKE_SCRATCH = `
const fs = require('node:fs');
const [cmd, name, flag, parent] = process.argv.slice(2);
if (cmd === 'new') {
  fs.mkdirSync(parent + '/' + name, { recursive: true });
  fs.writeFileSync(parent + '/' + name + '/scratchpad.json', '{}');
} else if (process.env.SCRATCH_DOWN) process.exit(1);
else fs.writeFileSync(name + '/scratchpad.json', JSON.stringify({ ...JSON.parse(fs.readFileSync(name + '/scratchpad.json')), files: [{ path: flag }] }));
`;

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-projects-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'cck.js'), FAKE_CCK);
  fs.writeFileSync(path.join(dir, 'scratch.js'), FAKE_SCRATCH);
  const run = (script, args, { session, input, more } = {}) => {
    const env = { ...process.env, CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_SESSION_ID: session ?? '', ...more };
    env.CCK_CLI = path.join(dir, 'cck.js');
    env.SCRATCH_CLI = path.join(dir, 'scratch.js');
    env.CCK_LOG = path.join(dir, 'calls');
    return spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd: dir, env, encoding: 'utf8', input });
  };
  const hook = (session_id) => {
    const r = run('hook.mjs', [], { input: JSON.stringify({ session_id }) });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  return { dir, cli: (args, session, more) => run('projects.mjs', args, { session, more }), hook };
}

test('a session that was not promoted gets nothing', (t) => {
  const { cli, hook } = setup(t);
  assert.equal(hook('a'), '');
  cli(['promote', 'Demo'], 'a');
  assert.equal(hook('b'), '');
});

test('the lead gets its role', (t) => {
  const { cli, hook } = setup(t);
  assert.equal(cli(['promote', 'Demo'], 'a').status, 0);
  assert.match(hook('a'), /lead of the project .*hub-projects:lead-project skill/);
});

test('the hook runs on resume and compact only, so /clear starts a session without the role', () => {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(SCRIPTS, '../hooks/hooks.json'), 'utf8'));
  assert.deepEqual(Object.keys(hooks), ['SessionStart']);
  assert.deepEqual(hooks.SessionStart.map((h) => h.matcher), ['resume|compact']);
});

test('demote ends the role and keeps the notes', (t) => {
  const { dir, cli, hook } = setup(t);
  cli(['promote', 'My Demo'], 'a');
  assert.equal(cli(['demote'], 'a').status, 0);
  assert.equal(hook('a'), '');
  assert.ok(fs.existsSync(path.join(dir, '_scratchpads/my-demo/knowledge/project.md')));
});

test('a second session needs --take-over, and existing notes stay', (t) => {
  const { dir, cli, hook } = setup(t);
  cli(['promote', 'Demo'], 'a');
  const notes = path.join(dir, '_scratchpads/demo/knowledge/project.md');
  fs.writeFileSync(notes, 'kept');
  assert.equal(cli(['promote', 'Demo'], 'b').status, 1);
  assert.equal(cli(['promote', 'Demo', '--take-over'], 'b').status, 0);
  assert.equal(fs.readFileSync(notes, 'utf8'), 'kept');
  assert.equal(hook('a'), '');
});

test('board moves the workers to a lead that took over, and the hook asks until then', (t) => {
  const { dir, cli, hook } = setup(t);
  cli(['promote', 'Demo'], 'a');
  assert.equal(cli(['board'], 'a').status, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'calls'), 'utf8'), /session group/, 'a new lead stays where it is');
  cli(['promote', 'Demo', '--take-over'], 'b');
  assert.match(hook('b'), /run `board`/);
  fs.rmSync(path.join(dir, 'calls'));
  const r = cli(['board'], 'b');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Not done: .*gone/);
  const calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8');
  assert.match(calls, /session group b g1$/m, 'takes the place of the earlier lead');
  const nested = calls.match(/session group \S+ --parent b/g);
  assert.deepEqual(nested, ['session group w1 --parent b', 'session group w2 --parent b']);
  assert.doesNotMatch(hook('b'), /run `board`/);
});

test('leads that never ran board are cleared away by a later one', (t) => {
  const { cli } = setup(t);
  cli(['promote', 'Demo'], 'a');
  for (const id of ['b', 'c']) cli(['promote', 'Demo', '--take-over'], id);
  assert.deepEqual(JSON.parse(cli(['list'], 'c').stdout)[0].earlier, ['a', 'b']);
  assert.equal(cli(['board'], 'c').status, 0);
  assert.deepEqual(JSON.parse(cli(['list'], 'c').stdout)[0].earlier, []);
});

test('the same name in another folder is refused, and a deleted pad is made again', (t) => {
  const { dir, cli } = setup(t);
  cli(['promote', 'Demo'], 'a');
  cli(['demote'], 'a');
  fs.rmSync(path.join(dir, '_scratchpads'), { recursive: true });
  assert.equal(cli(['promote', 'Demo'], 'b').status, 0);
  assert.ok(fs.existsSync(path.join(dir, '_scratchpads/demo/knowledge/project.md')));
  cli(['demote'], 'b');
  const store = path.join(dir, 'hub-projects/projects.json');
  fs.writeFileSync(store, fs.readFileSync(store, 'utf8').replace('_scratchpads', 'elsewhere'));
  assert.match(cli(['promote', 'Demo'], 'c').stderr, /another folder/);
});

test('an earlier lead that now leads another project keeps its pin and workers', (t) => {
  const { dir, cli } = setup(t);
  cli(['promote', 'P'], 'a');
  cli(['demote'], 'a');
  cli(['promote', 'Q'], 'a');
  cli(['promote', 'P'], 'b');
  fs.rmSync(path.join(dir, 'calls'));
  assert.equal(cli(['board'], 'b').status, 0);
  const calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8');
  assert.doesNotMatch(calls, /pin a --unpin|--parent b|session group b/);
  assert.match(calls, /doc unlink .*project\.md --session a/);
});

test('demote right after a take-over also unmarks the session before it', (t) => {
  const { dir, cli } = setup(t);
  cli(['promote', 'Demo'], 'a');
  cli(['promote', 'Demo', '--take-over'], 'b');
  assert.equal(cli(['demote'], 'b').status, 0);
  assert.match(fs.readFileSync(path.join(dir, 'calls'), 'utf8'), /session pin a --unpin/);
});

test('board keeps an earlier lead to clear away when Kanban does not answer', (t) => {
  const { cli } = setup(t);
  cli(['promote', 'Demo'], 'a');
  cli(['promote', 'Demo', '--take-over'], 'b');
  assert.match(cli(['board'], 'b', { CCK_DOWN: '1' }).stdout, /Run `board` again/);
  assert.deepEqual(JSON.parse(cli(['list'], 'b').stdout)[0].earlier, ['a']);
  cli(['board'], 'b');
  assert.deepEqual(JSON.parse(cli(['list'], 'b').stdout)[0].earlier, []);
});

test('a promote after a failed registration registers the index', (t) => {
  const { dir, cli } = setup(t);
  assert.equal(cli(['promote', 'Demo'], 'a', { SCRATCH_DOWN: '1' }).status, 1);
  assert.equal(cli(['promote', 'Demo'], 'a').status, 0);
  assert.match(fs.readFileSync(path.join(dir, '_scratchpads/demo/knowledge/scratchpad.json'), 'utf8'), /project\.md/);
});

test('the pad goes in the folder the session started in', (t) => {
  const { dir, cli } = setup(t);
  const start = path.join(dir, 'repo');
  fs.mkdirSync(path.join(dir, 'projects/x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'projects/x/a.jsonl'), `{"type":"mode"}\n${JSON.stringify({ cwd: start })}\n${JSON.stringify({ cwd: dir })}\n`);
  assert.equal(cli(['promote', 'Demo'], 'a').status, 0);
  const pad = path.join(start, '_scratchpads/demo/knowledge');
  assert.ok(fs.existsSync(path.join(pad, 'project.md')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(pad, 'scratchpad.json'), 'utf8')).name, 'Demo', 'not the name of the folder');
});

test('without a name, the project gets the title of the session', (t) => {
  const { dir, cli } = setup(t);
  assert.match(cli(['promote'], 'a').stderr, /no title .*Pick a short name/);
  fs.mkdirSync(path.join(dir, 'projects/x'), { recursive: true });
  const lines = [
    { type: 'custom-title', customTitle: 'old' },
    { type: 'custom-title', customTitle: 'Daily "sync" notes' },
    { type: 'user', message: 'a "customTitle" in {"type":"custom-title"} text' },
    { type: 'ai-title', aiTitle: 'Generated' },
  ];
  const write = (session, l) => fs.writeFileSync(path.join(dir, `projects/x/${session}.jsonl`), l.map((x) => JSON.stringify(x)).join('\n'));
  write('a', lines);
  write('b', lines.slice(2));
  assert.match(cli(['promote'], 'a').stdout, /project "Daily sync notes"/);
  assert.match(cli(['promote'], 'b').stdout, /project "Generated"/);
  write('a', [{ type: 'custom-title', customTitle: 'Renamed' }]);
  assert.match(cli(['promote'], 'a').stdout, /project "Daily sync notes"/, 'a lead keeps its project');
});

test('changes from many sessions at once are all kept', async (t) => {
  const { dir } = setup(t);
  const store = require('node:url').pathToFileURL(path.join(SCRIPTS, 'store.mjs')).href;
  const code = `import { updateProject } from ${JSON.stringify(store)}; for (let i = 0; i < 5; i++) updateProject(process.argv[1] + i, () => {});`;
  const one = (n) => new Promise((done) => spawn(process.execPath, ['--input-type=module', '-e', code, n], { env: { ...process.env, CLAUDE_CONFIG_DIR: dir }, stdio: 'inherit' }).on('close', done));
  assert.deepEqual(await Promise.all(['a', 'b', 'c', 'd'].map(one)), [0, 0, 0, 0]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'hub-projects/projects.json'), 'utf8')).projects.length, 20);
});
