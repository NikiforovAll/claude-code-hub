// The zoom keys on a real board: they zoom the canvas, and not the page on the board too.
// By hand: node --test test/zoom.e2e.mjs. Needs the cck submodule. Chrome and playwright-core: see cck/test/e2e/board.mjs.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { promisify } from 'node:util';
import { freePort, is, openPage, press, settled, showTerminal, startBoard, waitFor } from '../../../cck/test/e2e/board.mjs';

const EXAMPLE = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(EXAMPLE, 'plugin/plugins/excalidraw/scripts/excalidraw.mjs');
const KEYS = [
  ['Control+Minus', 90],
  ['Control+Equal', 100],
  ['Control+Shift+Equal', 110],
  ['Control+Shift+Minus', 100],
  ['Control+NumpadSubtract', 90],
  ['Control+NumpadAdd', 100],
  ['Control+Minus', 90],
  ['Control+0', 100],
  ['Control+Minus', 90],
  ['Control+Numpad0', 100],
];
// Where the add-on is, and the tab that shares the screen with it.
const PLACES = { 'a tab': {}, 'a split with the terminal': { beside: 'terminal' }, 'a split with a document': { beside: 'document' }, 'the rail': { rail: true } };
let board;
let server;
let address;

before(async () => {
  board = await startBoard();
  const port = await freePort();
  address = `http://localhost:${port}/`;
  server = spawn(process.execPath, [path.join(EXAMPLE, 'server.mjs')], { env: { ...process.env, CCK_URL: '', PORT: port }, stdio: 'inherit' });
  await waitFor(async () => (await fetch(address)).ok, 'the server');
  await board.setStyle('tab');
});

after(async () => {
  server?.kill();
  if (server?.exitCode === null) await once(server, 'exit');
  await board?.stop();
});

async function openAddon({ beside, rail }) {
  const sid = await board.startSession('Zoom');
  const url = `${address}?${new URLSearchParams({ session: sid, project: board.cwd, folder: '' })}`;
  const { addon } = await board.call('POST', '/api/addons', { url, title: 'Excalidraw', scope: sid, ...(!rail && { place: 'pane' }) });
  if (beside) await board.row(sid, { kind: 'split', l: beside === 'terminal' ? beside : await board.addDocument(sid), r: addon.id });
  const { page, closePage } = await openPage(board, sid, { width: 1500, height: 900 });
  if (rail) await showTerminal(page);
  await page.locator(rail ? '#dock-rail [data-rail][title^="Excalidraw"]' : `#pane-strip .pane-tab[data-pane="${addon.id}"]`).click();
  if (beside === 'terminal') await showTerminal(page);
  if (beside === 'document') assert.equal(await page.locator('.pane-view.on').count(), 2, 'both tabs of the split show');
  const frame = await waitFor(() => page.frames().find((f) => f.url().startsWith(address)), 'the add-on');
  page.setDefaultTimeout(4000);
  const element = await frame.frameElement();
  await waitFor(() => element.evaluate((el) => el.hostKeysSig), 'the keys of the board');
  await settled(page);
  return { page, closePage, frame, url, zooms: await pageZoomsOf(page) };
}

async function openDrawing({ frame, url }) {
  const file = path.join(board.cwd, 'zoom.excalidraw');
  fs.writeFileSync(file, JSON.stringify({ type: 'excalidraw', elements: [] }));
  await promisify(execFile)(process.execPath, [SCRIPT, 'add', file, '--url', url]);
  await waitFor(() => frame.evaluate(() => document.body.dataset.ready), 'the drawing');
  await frame.locator('canvas.interactive').click({ position: { x: 200, y: 300 } });
}

const pageZoomsOf = (page) => page.evaluate(() => [...pageZooms.values()]);
// A narrow canvas does not show its zoom. The page saves it with the view.
const canvasZoom = (frame) =>
  frame.evaluate(() => {
    const view = Object.keys(sessionStorage).find((key) => key.startsWith('view:'));
    return Math.round((view ? JSON.parse(sessionStorage.getItem(view)).zoom.value : 1) * 100);
  });

for (const [name, place] of Object.entries(PLACES)) {
  test(`the zoom keys and Ctrl+wheel zoom only the canvas, in ${name}`, async () => {
    const at = await openAddon(place);
    const { page, frame, zooms } = at;
    const size = () => page.evaluate(() => [devicePixelRatio, termState.fontSize]);
    const zoomTo = async (key, want) => {
      await press(page, key);
      await is(() => canvasZoom(frame), want, key);
      assert.deepEqual(await pageZoomsOf(page), zooms, `${key} leaves the zoom of the page`);
    };
    await openDrawing(at);
    const before = await size();
    for (const [key, want] of KEYS) await zoomTo(key, want);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, 100);
    await page.keyboard.up('Control');
    await is(() => canvasZoom(frame), 90, 'Ctrl+wheel');
    await frame.locator('#copy').focus();
    await zoomTo('Control+Equal', 100);
    assert.deepEqual(await size(), before);
    await at.closePage();
  });
}

test('the zoom keys while a text is typed, and with no drawing open', async () => {
  const at = await openAddon({});
  const { page, frame, zooms } = at;
  await frame.locator('#message').click();
  await press(page, 'Control+Minus');
  await openDrawing(at);
  assert.equal(await canvasZoom(frame), 100);
  await page.keyboard.press('t');
  await frame.locator('canvas.interactive').click({ position: { x: 300, y: 300 } });
  await frame.waitForSelector('textarea.excalidraw-wysiwyg');
  await page.keyboard.type('a-b');
  await page.keyboard.press('Control+Minus');
  await is(() => canvasZoom(frame), 90);
  assert.equal(await frame.inputValue('textarea.excalidraw-wysiwyg'), 'a-b');
  assert.deepEqual(await pageZoomsOf(page), zooms);
  await at.closePage();
});

test('the other keys of the board still reach it', async () => {
  const at = await openAddon({});
  await openDrawing(at);
  await at.page.keyboard.press('Control+Shift+KeyP');
  await waitFor(() => at.page.evaluate(() => document.activeElement.id === 'session-picker-input'), 'the list of sessions');
  await at.closePage();
});
