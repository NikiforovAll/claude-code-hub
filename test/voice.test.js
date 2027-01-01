const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createVoice, providerToSave } = require('../lib/voice');
const { createHexStream } = require('../lib/voice/hex-stream');
const { createHex, hexDir, hexExe } = require('../lib/voice/hex');

const NO_SPEECH = () => ({ look: () => false });
const ALL = { 'session.paste': {}, 'session.new': {} };

function voiceWith({ actions = ALL, said = '', cfg = {}, deps = {} } = {}) {
  const speech = () => ({ look: () => true, start: async () => ({ ok: true }), stop: async () => ({ ok: true, text: said }) });
  return createVoice({ provider: 'hex', ...cfg }, () => ({ actions }), { speech, ...deps });
}

describe('voice', () => {
  it('starts a new session after "hub", with the rest as its prompt', async () => {
    const v = voiceWith();
    assert.deepEqual(await v.decide('Hub, new session.'), {
      kind: 'invoke',
      action: 'session.new',
      params: {},
      label: 'New session',
    });
    assert.deepEqual((await v.decide('Hub. Start a new session, fix the flaky login test.')).params, {
      prompt: 'fix the flaky login test.',
    });
  });

  it('knows each phrase for a new session and a task after the prefix', async () => {
    const v = voiceWith({ actions: { ...ALL, 'task.add': {} } });
    for (const said of ['Hub create a session', 'hub session', 'Hob, start a new session']) {
      assert.equal((await v.decide(said)).action, 'session.new', said);
    }
    for (const said of ['Hub, add a task, fix the login.', 'hub create task fix the login', 'Hab: task fix the login']) {
      assert.deepEqual(await v.decide(said), {
        kind: 'invoke',
        action: 'task.add',
        params: { subject: 'fix the login' },
        label: 'Add task',
      });
    }
    assert.deepEqual((await v.decide('hub add task')).params, {});
    assert.deepEqual(v.live('Hub add task fix the'), {
      text: 'fix the',
      newSession: false,
      command: 'Add task',
      action: 'task.add',
      params: { description: 'fix the' },
    });
    assert.equal((await voiceWith().decide('hub add a task fix it')).kind, 'unknown');
  });

  it('holds the words after the prefix as a command that is not known yet', async () => {
    const v = voiceWith();
    assert.deepEqual(v.live('Hub, ta'), { text: 'ta', newSession: false, command: 'Hub' });
    assert.deepEqual(await v.decide('Hub, play music'), { kind: 'unknown' });
  });

  const LONG = 'fix the login page, the submit button does nothing on Safari';
  const NO_BREAK = 'rename the voice pill to voice status because people get confused';

  it('keeps a long task whole in the description, titled by its first clause with no model', async () => {
    const v = voiceWith({ actions: { ...ALL, 'task.add': {} } });
    const add = async (said) => (await v.decide(`Hub, add a task, ${said}`)).params;
    assert.deepEqual(await add('update the docs'), { subject: 'update the docs' });
    assert.deepEqual(await add(LONG), { subject: 'fix the login page', description: LONG });
    assert.deepEqual(await add(NO_BREAK), { subject: '', description: NO_BREAK });
  });

  it('asks the title model only for a long task, and drops a title that is not one line', async () => {
    const asked = [];
    const answers = { [LONG]: '"Fix Safari login submit."', [NO_BREAK]: 'Rename the voice pill\nbecause' };
    const ask = async (text) => {
      asked.push(text);
      return answers[text];
    };
    const v = voiceWith({ actions: { ...ALL, 'task.add': {} }, cfg: { taskTitleModel: 'haiku' }, deps: { ask } });
    const add = async (said) => (await v.decide(`Hub, add a task, ${said}`)).params;
    assert.deepEqual(await add(LONG), { subject: 'Fix Safari login submit', description: LONG });
    assert.deepEqual(await add(NO_BREAK), { subject: '', description: NO_BREAK });
    await add('update the docs');
    assert.equal(asked.length, 2);
  });

  it('lists its commands for the help panel', () => {
    assert.deepEqual(
      voiceWith().commands.map((c) => [c.action, c.say, c.param]),
      [
        ['session.new', 'new session', 'prompt'],
        ['session.find', 'switch to', 'name'],
        ['task.add', 'add a task', 'subject'],
        ['session.approve', 'approve', undefined],
        ['session.deny', 'deny', 'message'],
        ['session.next', 'next', undefined],
      ],
    );
    for (const c of voiceWith().commands) assert.ok(c.help.length <= 45, `help fits one panel line: ${c.help}`);
  });

  it('opens a session by name, and keeps "session" alone a new one', async () => {
    const v = voiceWith({ actions: { ...ALL, 'session.find': {} } });
    for (const said of [
      'Hub, open session docs panel.',
      'hub switch to the session docs panel',
      'Hub go to session, docs panel',
      'Hub, switch to docs panel.',
      'hub switch docs panel',
    ]) {
      assert.deepEqual(await v.decide(said), {
        kind: 'invoke',
        action: 'session.find',
        params: { name: 'docs panel' },
        label: 'Open session',
      });
    }
    assert.deepEqual((await v.decide('hub switch toast fix')).params, { name: 'toast fix' });
    assert.equal((await v.decide('hub open docs panel')).kind, 'unknown');
    assert.equal((await v.decide('hub session')).action, 'session.new');
    assert.equal((await v.decide('hub open a new session')).kind, 'unknown');
    assert.equal((await voiceWith().decide('hub open session docs')).kind, 'unknown');
  });

  it('approves, denies with a reason, and moves to the next session that needs the user', async () => {
    const v = voiceWith({ actions: { ...ALL, 'session.approve': {}, 'session.deny': {}, 'session.next': {} } });
    const invoke = (action, label, params = {}) => ({ kind: 'invoke', action, params, label });
    for (const said of ['Hub, approve.', 'hub yes', 'Hob allow', 'hub accept!']) {
      assert.deepEqual(await v.decide(said), invoke('session.approve', 'Approve'), said);
    }
    assert.deepEqual(await v.decide('Hub, deny.'), invoke('session.deny', 'Deny'));
    assert.deepEqual(
      await v.decide('Hub, no, use the staging database instead.'),
      invoke('session.deny', 'Deny', { message: 'use the staging database instead' }),
    );
    for (const said of ['Hub, next.', 'hub next waiting', 'Hub next session', 'hub, next one']) {
      assert.deepEqual(await v.decide(said), invoke('session.next', 'Next'), said);
    }
    assert.deepEqual(await v.decide('Hub, yes, but not that file'), { kind: 'unknown' });
    assert.deepEqual(await v.decide('hub next time run the tests'), { kind: 'unknown' });
    assert.equal((await v.decide('hub now')).kind, 'unknown');
    assert.equal((await v.decide('hub nothing')).kind, 'unknown');
    assert.equal((await v.decide('yes')).action, 'session.paste');
    assert.equal((await voiceWith().decide('hub approve')).kind, 'unknown');
  });

  it('runs only the actions of the tab the hold is on', async () => {
    const actions = {
      'session.paste': { app: 'kanban' },
      'session.new': { app: 'kanban' },
      'task.add': { app: 'kanban' },
    };
    const v = voiceWith({ actions });
    assert.equal((await v.decide('Hub, new task check the docs', 'kanban')).action, 'task.add');
    assert.equal((await v.decide('fix the test', 'kanban')).action, 'session.paste');
    assert.deepEqual(await v.decide('Hub, new task check the docs', 'cost'), { kind: 'unknown' });
    assert.deepEqual(await v.decide('fix the test', 'cost'), { kind: 'unknown' });
    assert.deepEqual(v.live('hub new session fix', 'cost'), { text: 'new session fix', newSession: false, command: 'Hub' });
    assert.equal((await v.decide('New task check the docs', 'kanban')).action, 'session.paste');
  });

  it('pastes anything else as a draft, with no Enter', async () => {
    const v = voiceWith();
    for (const text of ['Fix the failing test.', 'New session, fix it', 'Add a task to the plan', 'hubris is a bug']) {
      assert.deepEqual(await v.decide(` ${text} `), {
        kind: 'invoke',
        action: 'session.paste',
        params: { text },
      });
    }
  });

  it('pastes "new session" when no app starts sessions', async () => {
    const v = voiceWith({ actions: { 'session.paste': {} } });
    assert.equal((await v.decide('new session')).action, 'session.paste');
  });

  it('gives unknown without a paste action, and none for silence', async () => {
    const v = voiceWith({ actions: {} });
    assert.deepEqual(await v.decide('fix it'), { kind: 'unknown' });
    assert.deepEqual(await v.decide('  .  '), { kind: 'none' });
  });

  it('decides on stop', async () => {
    const v = voiceWith({ said: 'Hub, new session' });
    assert.deepEqual(await v.stop(), {
      ok: true,
      text: 'Hub, new session',
      command: { kind: 'invoke', action: 'session.new', params: {}, label: 'New session' },
    });
  });

  it('splits live text at "new session"', async () => {
    const stream = () => ({
      audio: async () => ({ ok: true, text: 'Hub. New session. Fix the' }),
      finish: async () => ({ ok: true, text: 'Hub. New session. Fix the test' }),
    });
    const v = createVoice({ provider: 'hex' }, () => ({ actions: ALL }), { speech: NO_SPEECH, stream });
    assert.deepEqual(v.live('fix the test'), { text: 'fix the test', newSession: false });
    assert.deepEqual(await v.stream.audio(Buffer.alloc(4)), { ok: true, text: 'Fix the', newSession: true });
    const done = await v.stream.finish();
    assert.equal(done.text, 'Fix the test');
    assert.equal(done.command.action, 'session.new');
    const plain = createVoice({ provider: 'hex' }, () => ({ actions: { 'session.paste': {} } }), { speech: NO_SPEECH, stream });
    assert.deepEqual(plain.live('New session. Fix'), { text: 'New session. Fix', newSession: false });
  });

  it('folds Hex stream events into the text so far', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hex-'));
    const apiFile = path.join(dir, 'local-api.json');
    fs.writeFileSync(apiFile, JSON.stringify({ port: 1, token: 't' }));
    const events = [
      { type: 'partial', segment: 0, stable: 'New session', tentative: '' },
      { type: 'segment', segment: 0, text: 'New session.' },
      { type: 'partial', segment: 1, stable: 'Fix the', tentative: ' test' },
    ];
    const sent = [];
    const json = (body, status = 200) => ({ status, ok: status < 300, text: async () => JSON.stringify(body) });
    const fetchImpl = async (url, opts) => {
      sent.push(`${opts.method} ${url.replace(/^http:\/\/[^/]+/, '')}`);
      if (url.endsWith('/streams')) return json({ id: 7, ownerToken: 'o' });
      if (url.endsWith('/events')) {
        const enc = new TextEncoder();
        return { body: (async function* () { for (const e of events) yield enc.encode(`data: ${JSON.stringify(e)}\n\n`); })() };
      }
      if (url.endsWith('/finish')) return json({ text: ' New session. Fix the test ' });
      return json({}, 204);
    };
    const s = createHexStream({ apiFile, fetchImpl });
    assert.deepEqual(await s.start(), { ok: true, sampleRate: 16000 });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(await s.audio(Buffer.alloc(4)), { ok: true, text: 'New session. Fix the test' });
    assert.deepEqual(await s.finish(), { ok: true, text: 'New session. Fix the test' });
    assert.deepEqual(await s.audio(Buffer.alloc(4)), { ok: false, error: 'no live stream' });
    assert.ok(sent.includes('POST /streams/7/audio'));
    const missing = createHexStream({ apiFile: path.join(dir, 'none.json'), fetchImpl });
    assert.equal((await missing.start()).unsupported, true);
  });

  it("finds Hex's data folder on each OS", () => {
    const home = 'h';
    assert.equal(hexDir({ env: { APPDATA: 'ad' }, platform: 'win32', home }), path.join('ad', 'hex'));
    assert.equal(hexDir({ env: {}, platform: 'darwin', home }), path.join(home, 'Library', 'Application Support', 'hex'));
    assert.equal(hexDir({ env: {}, platform: 'linux', home }), path.join(home, '.local', 'share', 'hex'));
    assert.equal(hexDir({ env: { XDG_DATA_HOME: 'xd' }, platform: 'linux', home }), path.join('xd', 'hex'));
    assert.equal(hexDir({ env: { HEX_APPLICATION_SUPPORT_DIR: 'own', APPDATA: 'ad' }, platform: 'win32', home }), 'own');
  });

  it("finds the Hex CLI where each OS's installer puts it", () => {
    const put = (file) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '');
      return file;
    };
    const win = fs.mkdtempSync(path.join(os.tmpdir(), 'hex-'));
    const env = { HEX_APPLICATION_SUPPORT_DIR: win };
    assert.equal(hexExe({ env, platform: 'win32', home: win }), null);
    fs.writeFileSync(path.join(win, 'current-version'), '2.3.1\n');
    const exe = put(path.join(win, 'versions', '2.3.1', 'hex.exe'));
    assert.equal(hexExe({ env, platform: 'win32', home: win }), exe);

    const linux = fs.mkdtempSync(path.join(os.tmpdir(), 'hex-'));
    assert.equal(hexExe({ env: {}, platform: 'linux', home: linux }), null);
    const cli = put(path.join(linux, '.local', 'share', 'hex', 'current', 'hex'));
    assert.equal(hexExe({ env: {}, platform: 'linux', home: linux }), cli);

    const mac = fs.mkdtempSync(path.join(os.tmpdir(), 'hex-'));
    const app = put(path.join(mac, 'Applications', 'Hex.app', 'Contents', 'MacOS', 'hex'));
    assert.equal(hexExe({ env: {}, platform: 'darwin', home: mac }), fs.existsSync('/Applications/Hex.app/Contents/MacOS/hex') ? '/Applications/Hex.app/Contents/MacOS/hex' : app);
    assert.equal(hexExe({ env: { HEX_EXE: 'x' }, platform: 'darwin', home: mac }), 'x');
  });

  it('saves what `auto` used for a config with no named provider, and nothing for a named one', () => {
    for (const cfg of [{}, { provider: 'auto' }, { provider: null }]) {
      assert.equal(providerToSave(cfg, () => true), 'hex');
      assert.equal(providerToSave(cfg, () => false), 'browser');
    }
    for (const provider of ['hex', 'browser', 'nope']) {
      assert.equal(providerToSave({ provider }, () => assert.fail('looked for Hex')), null);
    }
  });

  it('looks for Hex only when Hex is chosen or it is asked to', () => {
    let looks = 0;
    const speech = () => ({ look: () => ++looks > 1 });
    const v = createVoice({ provider: 'browser' }, () => ({}), { speech });
    assert.deepEqual([looks, v.state()], [0, { provider: 'browser', hexInstalled: false }]);
    v.setProvider('hex');
    assert.deepEqual([looks, v.state()], [1, { provider: 'hex', hexInstalled: false }]);
    assert.equal(v.lookForHex(), true);
    assert.equal(v.lookForHex(), false);
    assert.deepEqual([looks, v.state()], [3, { provider: 'hex', hexInstalled: true }]);
    assert.throws(() => v.setProvider('auto'), /unknown voice provider/);
    assert.equal(v.state().provider, 'hex');
  });

  it('ends a hold on the provider it began with, and refuses a new Hex one after a switch to Browser', async () => {
    const stream = () => ({
      start: async () => ({ ok: true }),
      audio: async () => ({ ok: true, text: 'fix' }),
      finish: async () => ({ ok: true, text: 'fix it' }),
    });
    const v = voiceWith({ said: 'fix it', deps: { stream } });
    assert.equal((await v.stream.start()).ok, true);
    v.setProvider('browser');
    assert.equal((await v.stream.audio(Buffer.alloc(4))).text, 'fix');
    assert.equal((await v.stream.finish()).command.params.text, 'fix it');
    assert.equal((await v.stop()).text, 'fix it');
    for (const r of [await v.stream.start(), await v.start()]) assert.match(r.error, /set to Browser/);
  });

  it('fails with Hex missing, and starts once Hex is there', async () => {
    let exe = null;
    const v = createVoice({ provider: 'hex' }, () => ({}), { speech: () => createHex({ find: () => exe }) });
    const r = await v.start();
    assert.equal(r.ok, false);
    assert.match(r.error, /^Hex is not installed\. Install it from https:\/\/anoma\.ly\/hex/);
    assert.equal(v.state().provider, 'hex');
    exe = process.execPath;
    v.lookForHex();
    assert.doesNotMatch((await v.start()).error, /not installed/);
  });

  it('decides on the text the browser heard', async () => {
    const v = createVoice({ provider: 'browser' }, () => ({ actions: ALL }));
    assert.deepEqual(await v.text('Hub new session, fix the'), { ok: true, text: 'fix the', newSession: true });
    const done = await v.text(' Fix the test ', true);
    assert.deepEqual(done, {
      ok: true,
      text: 'Fix the test',
      newSession: false,
      command: { kind: 'invoke', action: 'session.paste', params: { text: 'Fix the test' } },
    });
    assert.deepEqual((await v.text('', true)).command, { kind: 'none' });
    assert.equal((await v.start()).ok, false);
  });

  it('refuses an unknown provider or decider', () => {
    assert.throws(() => createVoice({ provider: 'nope' }), /provider/);
    assert.throws(() => createVoice({ provider: 'browser', decider: 'nope' }), /decider/);
  });
});
