'use strict';

// Voice control: a speech provider gives text, deciders turn it into a command for the hub page.
// A command is {kind: 'invoke', action, params, label?} | {kind: 'none'} | {kind: 'unknown'}.
// The local grammar runs first; a decider named in voice.decider gets only what the grammar did not
// know. Text no decider takes is a prompt: pasted into the session on screen as a draft. The page
// sends it when the user pressed Enter during the hold.
// The browser provider runs the browser's speech recognition on the hub page, which posts the text
// to text(); the server only decides. The hub never changes the provider by itself: speech that
// goes online is the user's choice.
const { VOICE_PROVIDERS } = require('../settings');
const { createHex, hexExe } = require('./hex');
const { createHexStream } = require('./hex-stream');
const { grammar, matchCommand, norm, commandList } = require('./grammar');
const { titleTask, askClaude } = require('./title');

const DECIDERS = { grammar: () => grammar };
const IN_BROWSER = { ok: false, error: 'Speech to text is set to Browser' };

// The provider to save for a config from before the setting, which had none or `auto`: the one that
// `auto` used. Null when there is nothing to save.
function providerToSave(cfg, hasHex = () => !!hexExe()) {
  if ((cfg.provider ?? 'auto') !== 'auto') return null;
  return hasHex() ? 'hex' : 'browser';
}

// cfg: config.json `voice`. ctx(): {apps, actions} for one decision, read per call.
function createVoice(cfg = {}, ctx = () => ({}), deps = {}) {
  const speech = (deps.speech ?? createHex)();
  const stream = (deps.stream ?? createHexStream)();
  let provider;
  let hexInstalled = false;
  // True when the answer is not the one from the last look.
  const lookForHex = () => {
    const before = hexInstalled;
    hexInstalled = speech.look();
    return hexInstalled !== before;
  };
  function setProvider(name) {
    if (!VOICE_PROVIDERS.includes(name)) throw new Error(`unknown voice provider ${name}`);
    provider = name;
    if (name === 'hex') lookForHex();
  }
  setProvider(cfg.provider);
  const named = cfg.decider && cfg.decider !== 'grammar' ? cfg.decider : null;
  if (named && !DECIDERS[named]) throw new Error(`unknown voice decider ${named}`);
  const deciders = [grammar, ...(named ? [DECIDERS[named](cfg)] : [])];

  // app: the page's tab. Voice runs only the actions that app handles, so a hold never switches tabs.
  const canIn = (c, app) => (action) => Object.hasOwn(c.actions ?? {}, action) && (!app || c.actions[action].app === app);
  const titleModel = cfg.taskTitleModel;
  const ask = titleModel ? (deps.ask ?? ((text, c) => askClaude(text, titleModel, c.configDir))) : null;

  async function withTitle(command, c) {
    if (command.action !== 'task.add' || !command.params.subject) return command;
    const params = await titleTask(command.params.subject, ask && ((text) => ask(text, c)));
    return { ...command, params };
  }

  async function decide(text, app) {
    if (!norm(text)) return { kind: 'none' };
    const c = ctx();
    const input = { text, apps: c.apps ?? {}, can: canIn(c, app) };
    for (const d of deciders) {
      const command = await d(input);
      if (command) return command.kind === 'invoke' ? withTitle(command, c) : command;
    }
    if (!input.can('session.paste')) return { kind: 'unknown' };
    return { kind: 'invoke', action: 'session.paste', params: { text: text.trim() } };
  }

  async function stop(app) {
    const r = await speech.stop();
    if (!r.ok) return r;
    return { ...r, command: await decide(r.text, app) };
  }

  // Live text while the key is held: {text, newSession, command?}. With newSession, text is the prompt
  // after "new session", so the page opens the dialog at once and types the rest into it. With
  // command (its label), text is the rest after the prefix or phrase, which the page shows but never types.
  // action names the matched row; a row with a live dialog carries the words so far as its params.
  function live(text, app) {
    const m = matchCommand(text, canIn(ctx(), app));
    if (!m) return { text, newSession: false };
    if (m.action === 'session.new') return { text: m.rest, newSession: true };
    const r = { text: m.rest, newSession: false, command: m.label };
    if (!m.action) return r;
    return { ...r, action: m.action, ...(m.live && { params: { [m.live.param]: m.rest } }) };
  }

  // The browser provider's text so far, and its final text with the command.
  async function text(said, final, app) {
    const t = String(said ?? '').trim();
    if (!final) return { ok: true, ...live(t, app) };
    return { ok: true, ...live(t, app), command: await decide(t, app) };
  }

  // Only a start checks the provider, so a hold ends on the one it began with.
  const inBrowser = () => provider === 'browser';
  const streamOps = {
    start: async () => (inBrowser() ? IN_BROWSER : stream.start()),
    audio: async (buf, app) => {
      const r = await stream.audio(buf);
      return r.ok ? { ...r, ...live(r.text, app) } : r;
    },
    finish: async (_body, app) => {
      const r = await stream.finish();
      return r.ok ? { ...r, ...live(r.text, app), command: await decide(r.text, app) } : r;
    },
    cancel: () => stream.cancel(),
  };

  return {
    state: () => ({ provider, hexInstalled }),
    setProvider,
    lookForHex,
    commands: commandList(),
    decide,
    live,
    text,
    stream: streamOps,
    start: async () => (inBrowser() ? IN_BROWSER : speech.start()),
    stop,
    dictate: () => speech.stop(),
    cancel: () => speech.cancel(),
  };
}

module.exports = { createVoice, providerToSave };
