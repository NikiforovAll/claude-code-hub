// The open drawing: loads it, saves the user's changes and merges the changes of others.
import { CaptureUpdateAction, restore, restoreElements, serializeAsJSON } from '../vendor/entry.js';
import { parseDrawing } from '../plugin/plugins/excalidraw/lib/scene.mjs';
import { call } from './api.mjs';
import { followChanges } from './layout.mjs';
import { byId, isChanged, isOther, isTouched, merge, mergeState, readable, snapshot } from './merge.mjs';
import { loadFonts } from './render.mjs';
import { stepsOf } from './steps.mjs';

const SAVE_MS = 500;
const TRIES = 3;
const STEP_MS = 200;
const ALL_STEPS_MS = 2000;
const MAX_STEPS = 20;
// The browser sends no larger body for a page that goes away.
const KEEPALIVE_BYTES = 60_000;
const FULL = ['id', 'x', 'y', 'width', 'height', 'seed', 'version', 'versionNonce', 'strokeColor', 'groupIds'];
const FULL_TEXT = [...FULL, 'fontFamily', 'originalText', 'lineHeight'];
// What Excalidraw keeps in a file beside the shapes.
const FILE_STATE = ['viewBackgroundColor', 'gridSize', 'gridStep', 'gridModeEnabled'];
const LINES = new Set(['arrow', 'line', 'freedraw']);

const isComplete = (e) => (e.type === 'text' ? FULL_TEXT : FULL).every((k) => e[k] !== undefined);
const textOf = (elements) => elements.map((e) => e.text ?? '').join('');
const fileState = (appState) => Object.fromEntries(FILE_STATE.map((k) => [k, appState?.[k]]));

// Excalidraw drops a shape without a size, and fails on a line without points. A text gets its real size later, when its font is there.
function withSize(e) {
  if (e.type === 'text') return e.width > 0 && e.height > 0 ? e : { ...e, width: 1, height: 1 };
  const [width, height] = [e.width ?? 100, e.height ?? (LINES.has(e.type) ? 0 : 100)];
  if (LINES.has(e.type) && !(Array.isArray(e.points) && e.points.length)) return { ...e, width, height, points: [[0, 0], [width, height]] };
  return e.width === width && e.height === height ? e : { ...e, width, height };
}

// `incomplete` are the ids of the shapes that lack something in the file. `base` are the shapes of the file before this text.
function parse(text, base) {
  const scene = parseDrawing(text);
  const incomplete = new Set();
  const elements = readable(scene.elements, base).map((e) => {
    // With an id, the page and the file mean the same shape.
    const full = withSize(typeof e.id === 'string' && e.id ? e : { ...e, id: crypto.randomUUID() });
    if (full !== e || !isComplete(e)) incomplete.add(full.id);
    return full;
  });
  return { elements, incomplete, files: scene.files ?? {}, state: fileState(scene.appState) };
}

const restored = ({ elements, files, state }) => restore({ elements, files, appState: state }, null, null, { repairBindings: true });

// A drawing that is not open. Null when there is no such file.
export async function readScene(path) {
  const got = await call('GET', 'file', { path });
  if (got.status === 404) return null;
  if (!got.ok) throw new Error(`The page could not read ${path}`);
  const next = parse(got.text);
  const { elements, files, appState } = restored(next);
  return { elements: await completed(elements, next.incomplete), files, background: appState.viewBackgroundColor };
}

// The shapes that the user types in, draws or drags now.
function busyIds(state) {
  const { editingTextElement, newElement, resizingElement, multiElement, editingLinearElement, selectedLinearElement } = state;
  const busy = [editingTextElement, newElement, resizingElement, multiElement].flatMap((e) => [e?.id, e?.containerId]);
  busy.push(editingLinearElement?.elementId);
  const isMoving = state.selectedElementsAreBeingDragged || state.isResizing || state.isRotating || selectedLinearElement?.isDragging;
  if (isMoving) busy.push(...Object.keys(state.selectedElementIds));
  return new Set(busy.filter(Boolean));
}

// Fills what a hand-made shape lacks, and moves what belongs to a shape that changed.
function place(elements, ids, before, busy) {
  if (!ids.size) return { placed: elements, isMoved: false };
  const live = elements.filter((e) => !e.isDeleted);
  const full = byId(restoreElements(live, null, { refreshDimensions: true, repairBindings: true }));
  const filled = elements.map((e) => (ids.has(e.id) && full.get(e.id)) || e);
  const placed = followChanges(filled, ids, before).map((e, n) => (busy.has(e.id) ? filled[n] : e));
  return { placed, isMoved: placed.some((e, n) => e !== filled[n]) };
}

async function completed(elements, incomplete) {
  if (!incomplete.size) return elements;
  await loadFonts(textOf(elements));
  return place(elements, incomplete, new Map(), new Set()).placed;
}

const whyNot = ({ status }) =>
  ({
    0: 'Not saved: the add-on does not answer',
    409: 'Could not save. Reload the drawing',
    413: 'Not saved: the drawing is larger than 20 MB',
  })[status] ?? 'Not saved: the file cannot be written';

/**
 * @param got       the server's answer with the file: {path, text, hash}
 * @param onStatus  gets the text for the header, and true when it is a problem
 * @param agent     {isHere, goTo}: whether the agent works on this drawing, and its pointer
 */
export function openDrawing(got, onStatus, agent) {
  const { path } = got;
  const first = parse(got.text);
  const initial = restored(first);
  let { elements: base, state: baseState } = first;
  let { hash } = got;
  let api = null;
  let fit = null;
  // What the page last put in the editor or saved. A shape that differs from it was changed by the user.
  let synced = new Map();
  let syncedState = null;
  // The editor has something that the file lacks, and that is no change of the user.
  let needsSave = false;
  let isBroken = false;
  let isClosed = false;
  let timer = null;
  let seen = null;
  // The hash of the text that the page shows in steps now, and what ends the wait for the next step.
  let coming = '';
  let hurry = () => {};
  let begin;
  // Nothing runs before the editor has the drawing.
  let turn = new Promise((resolve) => (begin = resolve));

  // What comes next does not wait for the steps.
  const inTurn = (run) => {
    hurry();
    turn = turn.then(() => (isClosed ? undefined : run())).catch((e) => {
      console.error(e);
      onStatus('Not saved: the page had an error. Reload it', true);
    });
    return turn;
  };
  const elementsNow = () => api.getSceneElementsIncludingDeleted();
  const stateNow = () => fileState(api.getAppState());
  const isDirty = () => needsSave || JSON.stringify(stateNow()) !== JSON.stringify(syncedState) || isChanged(elementsNow(), synced);
  // Not a step of the user's Ctrl+Z.
  const show = (elements, appState = {}) => api.updateScene({ elements, appState, captureUpdate: CaptureUpdateAction.NEVER });

  // False when the file is broken. Then the page keeps the drawing and does not write over the file.
  async function take(text, newHash, { inSteps = false } = {}) {
    let next;
    try {
      next = parse(text, base);
    } catch (e) {
      isBroken = true;
      onStatus(`Not saved: another program broke the file. ${e.message}`, true);
      return false;
    }
    if (inSteps && agent.isHere() && !next.incomplete.size) await showSteps(next, newHash);
    await apply(next, next.elements, newHash);
    isBroken = false;
    return true;
  }

  // Shows all but the last step, which `take` shows with the new hash. Until then the page keeps the old one. A save in between then finds the new text and takes the rest of it.
  async function showSteps(next, newHash) {
    const steps = stepsOf(base, next.elements, MAX_STEPS);
    const later = new Set(steps.flat());
    const was = byId(base);
    const ms = Math.min(STEP_MS, ALL_STEPS_MS / steps.length);
    const other = next.elements.find((e) => was.has(e.id) && !e.containerId && isOther(e, was.get(e.id)));
    if (other) agent.goTo(other, STEP_MS);
    if (!steps.length) return;

    coming = newHash;
    const hurried = new Promise((resolve) => (hurry = () => resolve(true)));
    const showNow = () => apply(next, next.elements.filter((e) => !later.has(e)), hash);
    if (!elementsNow().some((e) => !e.isDeleted)) fit(next.elements);
    await showNow();
    for (const shapes of steps) {
      agent.goTo(shapes[0], ms);
      const isHurried = await Promise.race([hurried, new Promise((resolve) => setTimeout(resolve, ms))]);
      for (const e of shapes) later.delete(e);
      if (!later.size || isHurried || isChanged(elementsNow(), synced) || busyIds(api.getAppState()).size) break;
      await showNow();
    }
    coming = '';
  }

  // Puts `theirs`, the shapes of the file or a part of them, in the editor.
  async function apply(next, theirs, newHash) {
    await loadFonts(textOf(next.elements));
    // From here to `show` nothing waits, so the user can change nothing in between.
    const mine = elementsNow();
    const busy = busyIds(api.getAppState());
    const result = merge({ base, synced, mine, theirs, busy });
    const taken = new Set([...result.added, ...result.changed]);
    const { placed, isMoved } = place(result.elements, taken, byId(mine), busy);

    const users = new Set([...result.conflicts, ...mine.filter((e) => isTouched(e, synced.get(e.id))).map((e) => e.id)]);
    const shown = snapshot(placed, synced);
    for (const { id } of placed) {
      if (users.has(id)) continue;
      if (shown.has(id)) synced.set(id, shown.get(id));
      else synced.delete(id);
    }
    needsSave ||= isMoved || result.isRepaired || result.conflicts.length > 0 || [...taken].some((id) => next.incomplete.has(id));

    const known = api.getFiles();
    const newFiles = Object.entries(next.files).filter(([id]) => !Object.hasOwn(known, id));
    if (newFiles.length) api.addFiles(newFiles.map(([, file]) => file));

    const { appState } = restored({ elements: [], files: {}, state: next.state });
    const change = mergeState({ base: baseState, synced: syncedState, mine: stateNow(), theirs: next.state });
    for (const key of change) syncedState[key] = appState[key];
    show(placed, Object.fromEntries(change.map((key) => [key, appState[key]])));
    base = theirs;
    baseState = next.state;
    hash = newHash;
    if (taken.size && !mine.some((e) => !e.isDeleted) && !coming) fit();
  }

  async function save({ isLeaving = false } = {}) {
    clearTimeout(timer);
    if (isBroken || !isDirty()) return;
    onStatus('Saving…');
    let result;
    for (let n = 0; n < TRIES; n++) {
      const entries = snapshot(elementsNow(), synced);
      const stateThen = stateNow();
      const text = `${serializeAsJSON(elementsNow(), api.getAppState(), api.getFiles(), 'local')}\n`;
      result = await call('PUT', 'file', { path, base: hash }, text, { keepalive: isLeaving && text.length < KEEPALIVE_BYTES });
      if (result.ok) {
        ({ elements: base, state: baseState } = parse(text));
        hash = result.hash;
        synced = entries;
        syncedState = stateThen;
        needsSave = false;
        return onStatus('Saved');
      }
      if (result.status !== 409) break;
      if (result.text === null) hash = '';
      else if (!(await take(result.text, result.hash))) return;
      else if (!isDirty()) return onStatus('Saved');
    }
    onStatus(whyNot(result), true);
  }

  async function sync() {
    const now = await call('GET', 'file', { path });
    if (now.status === 404) {
      hash = '';
      onStatus('The file is gone. Your next change writes it again', true);
    } else if (now.ok && (now.hash !== hash || isBroken)) {
      if (!(await take(now.text, now.hash, { inSteps: true }))) return;
      if (isDirty()) await save();
      else onStatus('Saved');
    }
  }

  return {
    path,
    initialData: { elements: initial.elements, files: initial.files, appState: fileState(initial.appState) },
    // The editor has the drawing. `fitTo` shows the whole of it.
    async start(editor, fitTo) {
      if (isClosed) return;
      api = editor;
      fit = fitTo;
      synced = snapshot(elementsNow());
      syncedState = stateNow();
      if (first.incomplete.size) {
        await loadFonts(textOf(base));
        const { placed } = place(elementsNow(), first.incomplete, new Map(), new Set());
        const users = new Set(elementsNow().filter((e) => isTouched(e, synced.get(e.id))).map((e) => e.id));
        for (const [id, entry] of snapshot(placed)) if (!users.has(id)) synced.set(id, entry);
        needsSave = true;
        show(placed);
      }
      begin();
      if (needsSave) await inTurn(save);
    },
    // Runs for each change of the editor, also while the user only moves the canvas.
    changed(elements) {
      if (!api || isClosed) return;
      let sum = elements.length;
      for (const e of elements) sum = (sum * 31 + e.versionNonce + e.version) | 0;
      const now = `${sum} ${JSON.stringify(stateNow())}`;
      if (now === seen) return;
      seen = now;
      clearTimeout(timer);
      timer = setTimeout(() => inTurn(save), SAVE_MS);
    },
    // Without a hash, it reads the file to see whether it changed.
    sync(newHash) {
      if (newHash === coming) return turn;
      return inTurn(() => (newHash !== hash || isBroken ? sync() : undefined));
    },
    flush: (options) => inTurn(() => save(options)),
    async close() {
      if (api) await inTurn(save);
      isClosed = true;
      begin();
      clearTimeout(timer);
    },
    scene: () => ({ elements: elementsNow(), files: api.getFiles(), background: api.getAppState().viewBackgroundColor }),
  };
}
