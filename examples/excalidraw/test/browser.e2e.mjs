// The page in a real browser, with the agent's script beside it. By hand: node --test test/browser.e2e.mjs
// Needs Chrome. With VIMIUM=<folder of an unpacked Vimium> it needs Chromium in CHROME=<exe>, because Chrome loads no
// extension from the command line. SHOTS=<folder> keeps the light and dark pictures.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright-core';

const EXAMPLE = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(EXAMPLE, 'plugin/plugins/excalidraw/scripts/excalidraw.mjs');
const { VIMIUM, CHROME, SHOTS } = process.env;
const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'excalidraw-e2e-'));
const root = path.join(dir, 'drawings');
const file = (name) => path.join(root, path.normalize(`${name}.excalidraw`));
const sceneOf = (name) => JSON.parse(fs.readFileSync(file(name), 'utf8'));
const write = (name, scene) => fs.writeFileSync(file(name), JSON.stringify({ type: 'excalidraw', ...scene }));
const read = (name) => sceneOf(name).elements.filter((e) => !e.isDeleted);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const remote = [];
const errors = [];
let server;
let context;
let page;
let address;

async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await Promise.resolve().then(check).catch(() => null);
    if (value) return value;
    if (Date.now() > end) assert.fail(`never: ${what}`);
    await wait(50);
  }
}

// `fetch` and Chrome refuse some low ports.
async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port < 12_000 ? freePort() : port;
}

function agent(input, ...args) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [SCRIPT, ...args, '--url', address], (e, out, err) => resolve({ code: e?.code ?? 0, out, err }));
    child.stdin.end(input);
  });
}

async function add(name) {
  const { code, err } = await agent('', 'add', file(name));
  assert.equal(code, 0, err);
  await rowOf(name).waitFor();
}

async function draw(name, shapes) {
  const { code, err } = await agent(JSON.stringify(shapes), 'draw', file(name), '--shapes', '-');
  assert.equal(code, 0, err);
}

const rowOf = (name) => page.locator(`.row[data-path=${JSON.stringify(file(name))}]`);
const isReadyAt = (path) => page.evaluate((path) => document.body.dataset.ready === path, path);
const isReady = (name) => isReadyAt(file(name));

async function open(name) {
  await rowOf(name).locator('.main').click();
  await until(() => isReady(name), `${name} is open`);
  // Excalidraw sets up its editor just after it gives out its API.
  await wait(400);
}

const tool = () => page.evaluate(() => document.querySelector('.App-toolbar input[type=radio]:checked')?.dataset.testid ?? '');
const isTool = (name) => until(async () => (await tool()).includes(name), `the tool is ${name}`, 1500);
const isSaved = () => until(async () => (await page.textContent('#state')) === 'Saved', 'saved');

async function drag(from, to) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 5 });
}

async function drawBox(from = [700, 600], to = [800, 650]) {
  await page.keyboard.press('r');
  await drag(from, to);
  await page.mouse.up();
}

before(async () => {
  fs.mkdirSync(root);
  const port = await freePort();
  address = `http://localhost:${port}/?${new URLSearchParams({ session: '', project: dir, folder: '' })}`;
  server = spawn(process.execPath, [path.join(EXAMPLE, 'server.mjs')], { env: { ...process.env, CCK_URL: '', PORT: port }, stdio: 'inherit' });
  await until(async () => (await fetch(address)).ok, 'the server answers');
  const args = VIMIUM ? ['--headless=new', `--disable-extensions-except=${VIMIUM}`, `--load-extension=${VIMIUM}`] : [];
  context = await chromium.launchPersistentContext(path.join(dir, 'profile'), {
    ...(CHROME ? { executablePath: CHROME } : { channel: 'chrome' }),
    headless: !VIMIUM,
    viewport: { width: 1200, height: 800 },
    colorScheme: 'light',
    args,
  });
  await context.route(
    (url) => /^(https?|wss?):$/.test(url.protocol) && url.host !== `localhost:${port}`,
    (route) => {
      remote.push(route.request().url());
      return route.abort();
    },
  );
  if (VIMIUM) await until(() => context.serviceWorkers().length, 'Vimium runs');
  page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(address);
});

after(async () => {
  await context?.close();
  server.kill();
  if (server.exitCode === null) await once(server, 'exit');
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

test('the agent draws, and the page shows it', async () => {
  await until(() => page.locator('#message').isVisible(), 'the empty page');
  await draw('checkout', [
    { id: 'web', label: 'Web shop', x: 0, y: 0 },
    { id: 'api', label: 'Orders API', x: 400, y: 0 },
    { type: 'arrow', id: 'call', from: 'web', to: 'api', label: 'order' },
  ]);
  await open('checkout');
  const { out } = await agent('', 'outline', file('checkout'));
  assert.match(out, /web rectangle "Web shop"/);
  assert.match(out, /call arrow "order" web -> api/);
  const { code, out: png, err } = await agent('', 'view', file('checkout'));
  assert.equal(code, 0, err);
  assert.equal(fs.readFileSync(png.split(/\r?\n/)[0]).subarray(1, 4).toString(), 'PNG');
});

test('the page glows while the agent works on the open drawing, and not for the user', async () => {
  const glows = () => page.evaluate(() => document.querySelector('#agent').classList.contains('on'));
  await draw('glow', [{ id: 'a', label: 'A', x: 0, y: 0 }]);
  await draw('other', [{ id: 'a', label: 'A', x: 0, y: 0 }]);
  await open('glow');
  await page.clock.install();
  await draw('glow', [{ id: 'b', label: 'B', x: 0, y: 300 }]);
  await until(glows, 'the glow comes');
  await page.clock.fastForward(21_000);
  await until(async () => !(await glows()), 'the glow ends');
  await page.clock.resume();
  await drawBox();
  await until(() => read('glow').length === 5, 'the box is in the file');
  await wait(400);
  assert.equal(await glows(), false, 'no glow for a change of the user');
  const { elements } = sceneOf('glow');
  write('glow', { elements: elements.map((e) => (e.id === 'a' ? { ...e, x: 20 } : e)) });
  await until(glows, 'the glow comes for an edit of the file');
  await open('other');
  assert.equal(await glows(), false, 'no glow on another drawing');
});

test('the pointer of the agent goes from shape to shape, and they appear one by one', async () => {
  await draw('steps', [{ id: 'first', label: 'First', x: 0, y: 0 }]);
  await open('steps');
  const place = () => page.evaluate(() => document.querySelector('#cursor').style.transform);
  const start = await place();
  await page.evaluate(() => {
    globalThis.places = new Set();
    new MutationObserver(() => places.add(document.querySelector('#cursor').style.transform)).observe(document.querySelector('#cursor'), { attributes: true });
  });
  const shapes = [0, 1, 2, 3, 4, 5].map((n) => ({ id: `s${n}`, label: `S${n}`, x: ((n % 3) - 1) * 260, y: n < 3 ? 130 : 260 }));
  await draw('steps', [...shapes, { type: 'arrow', id: 'link', from: 's0', to: 's1', label: 'to' }]);
  const text = fs.readFileSync(file('steps'), 'utf8');
  await wait(2400);
  assert.notEqual(await place(), start);
  assert.ok((await page.evaluate(() => places.size)) >= 5, 'it went to several places');
  assert.equal(fs.readFileSync(file('steps'), 'utf8'), text, 'to show the steps does not write the file');
  await drawBox();
  await until(() => read('steps').length === 17, 'all shapes and the box of the user are in the file');
  const link = read('steps').find((e) => e.id === 'link');
  assert.deepEqual([link.startBinding.elementId, link.endBinding.elementId], ['s0', 's1']);
});

test('the user draws while the shapes of the agent appear', async () => {
  await draw('between', [{ id: 'first', label: 'First', x: 0, y: 0 }]);
  await open('between');
  const shapes = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: `s${n}`, label: `S${n}`, x: n * 260, y: 300 }));
  await draw('between', [...shapes, { type: 'arrow', id: 'link', from: 's0', to: 's7' }]);
  await wait(250);
  await drawBox();
  await until(() => read('between').length === 20, 'all shapes and the box of the user are in the file');
  const link = read('between').find((e) => e.id === 'link');
  assert.deepEqual([link.startBinding.elementId, link.endBinding.elementId], ['s0', 's7']);
  await draw('between', shapes.map((s) => ({ ...s, id: `t${s.id}`, y: 600 })));
  await wait(100);
  await rowOf('steps').locator('.main').click();
  await until(() => isReady('steps'), 'another drawing opens');
  assert.equal(read('between').length, 36, 'nothing is lost when the drawing closes during the steps');
});

test('the hand has a pointer that shows on white', async () => {
  await open('glow');
  await page.mouse.click(700, 650);
  await page.keyboard.press('h');
  const cursor = () => page.evaluate(() => getComputedStyle(document.querySelector('canvas.interactive')).cursor);
  await until(async () => (await cursor()).endsWith(', grab'), 'the hand');
  await page.mouse.down();
  await until(async () => (await cursor()).endsWith(', grabbing'), 'the closed hand');
  await page.mouse.up();
  await page.keyboard.press('v');
});

test('Mermaid', async () => {
  const { code, err } = await agent('flowchart LR\n a[Cart] --> b[Payment]\n', 'draw', file('flow'), '--mermaid', '-');
  assert.equal(code, 0, err);
  assert.ok(read('flow').some((e) => e.type === 'arrow' && e.startBinding && e.endBinding));
});

test(`the keys of Excalidraw${VIMIUM ? ', with Vimium' : ''}`, async () => {
  await draw('keys', [{ id: 'one', label: 'One', x: 0, y: 0 }]);
  await open('keys');
  const { keyboard, mouse } = page;
  await mouse.click(700, 650);
  for (const [key, name] of Object.entries({ r: 'rectangle', d: 'diamond', o: 'ellipse', a: 'arrow', l: 'line', p: 'freedraw', t: 'text', e: 'eraser', h: 'hand', v: 'selection', 2: 'rectangle', 1: 'selection' })) {
    await keyboard.press(key);
    await isTool(name);
  }
  await drawBox([650, 600], [850, 700]);
  await keyboard.press('Enter');
  await page.waitForSelector('textarea.excalidraw-wysiwyg');
  await wait(200);
  await keyboard.type('fare jokes', { delay: 20 });
  await keyboard.press('Escape');
  await keyboard.press('o');
  await isTool('ellipse');
  await until(() => read('keys').some((e) => e.text === 'fare jokes'), 'the label is in the file');

  await keyboard.press('v');
  await mouse.click(950, 740);
  await wait(100);
  await mouse.click(660, 610);
  await wait(150);
  const count = read('keys').length;
  await keyboard.press('Control+c');
  await wait(200);
  await keyboard.press('Control+v');
  await until(() => read('keys').length === count + 2, 'pasted');
  await keyboard.press('Delete');
  await until(() => read('keys').length === count, 'deleted');
  await keyboard.press('Control+z');
  await until(() => read('keys').length === count + 2, 'undone');
});

test('the agent writes while the user has changes that are not saved', async () => {
  await draw('both', [{ id: 'mine', label: 'Mine', x: 0, y: 0 }, { id: 'old', label: 'Old name', x: 0, y: 300 }, { id: 'gone', label: 'Gone', x: 400, y: 300 }]);
  await open('both');
  const scene = sceneOf('both');
  await drawBox([500, 120], [600, 170]);
  const isTheirs = (e) => e.id !== 'gone' && e.containerId !== 'gone';
  const elements = scene.elements.filter(isTheirs).map((e) => (e.text === 'Old name' ? { ...e, text: 'New name', originalText: 'New name' } : e));
  write('both', { ...scene, elements });
  await until(() => {
    const now = read('both');
    return now.length === 5 && now.some((e) => e.text === 'New name') && !now.some((e) => e.id === 'gone');
  }, 'both changes are in the file');
  await isSaved();
});

test('opening a drawing and looking at it does not write it', async () => {
  await draw('still', [{ id: 'a', label: 'A', x: 0, y: 0 }]);
  const text = JSON.stringify(sceneOf('still'));
  fs.writeFileSync(file('still'), text);
  await open('still');
  await page.mouse.wheel(0, 200);
  await page.mouse.click(700, 650);
  await wait(900);
  assert.equal(fs.readFileSync(file('still'), 'utf8'), text);
});

test('the agent writes while the user drags a shape', async () => {
  await draw('drag', [{ id: 'box', label: 'Box', x: 0, y: 0, width: 300, height: 200, backgroundColor: '#d0ebff' }]);
  await open('drag');
  const before = read('drag').find((e) => e.id === 'box');
  const { left, top, width, height } = await page.evaluate(() => {
    const { left, top, width, height } = document.querySelector('canvas.interactive').getBoundingClientRect();
    return { left, top, width, height };
  });
  await page.keyboard.press('v');
  const at = [left + width / 2 - 60, top + height / 2 - 50];
  await drag(at, [at[0] + 80, at[1]]);
  await draw('drag', [{ id: 'new', label: 'New', x: 0, y: 500 }]);
  await wait(400);
  await page.mouse.move(at[0] + 100, at[1], { steps: 3 });
  await page.mouse.up();
  await until(() => {
    const now = read('drag');
    return now.some((e) => e.id === 'new') && now.find((e) => e.id === 'box').x > before.x + 50;
  }, 'the new box and the move are in the file');
});

test('a broken file is not written over, and comes back', async () => {
  await draw('broken', [{ id: 'a', label: 'A', x: 0, y: 0 }]);
  await open('broken');
  const good = fs.readFileSync(file('broken'), 'utf8');
  fs.writeFileSync(file('broken'), '{"elements": [');
  await until(async () => (await page.textContent('#state')).includes('broke the file'), 'the page says so');
  await drawBox();
  await wait(900);
  assert.equal(fs.readFileSync(file('broken'), 'utf8'), '{"elements": [');
  fs.writeFileSync(file('broken'), good);
  await until(() => read('broken').length === 3, 'the change of the user is saved');
});

test('a hand-made shape gets what it lacks', async () => {
  write('hand', { elements: [{ type: 'rectangle', x: 0, y: 0, width: 100, height: 50 }, { id: 't', type: 'text', x: 0, y: 100, text: 'Hello' }, null] });
  await add('hand');
  await open('hand');
  await until(() => read('hand').length === 2 && read('hand').every((e) => e.id && e.version && e.seed !== undefined), 'complete shapes');
  assert.ok(read('hand')[1].width > 10);
  const scene = sceneOf('hand');
  scene.elements.push({ id: 'later', type: 'text', x: 0, y: 200, text: 'Written by hand' });
  write('hand', scene);
  await until(() => read('hand').find((e) => e.id === 'later')?.width > 50, 'the later text has a size');
});

test('an arrow without points opens, and does not stop the page when the agent adds one', async () => {
  write('arrows', { elements: [{ id: 'one', type: 'arrow', x: 0, y: 0, width: 200, height: 50 }] });
  await add('arrows');
  await open('arrows');
  await until(() => read('arrows')[0].points?.length === 2 && read('arrows')[0].seed, 'the first arrow is complete');
  const scene = sceneOf('arrows');
  write('arrows', { ...scene, elements: [...scene.elements, { id: 'two', type: 'arrow', x: 0, y: 200, width: 200, height: 0 }] });
  await until(() => read('arrows').find((e) => e.id === 'two')?.points?.length === 2, 'the second arrow is complete');
  await isSaved();
});

test('a hand-made text has its real size in a picture of a drawing that is not open', async () => {
  write('closed', { elements: [{ id: 't', type: 'text', x: 0, y: 0, text: 'A long text by hand' }] });
  const { out, err } = await agent('', 'view', file('closed'));
  const png = fs.readFileSync(out.split(/\r?\n/)[0] || assert.fail(err));
  assert.ok(png.readUInt32BE(16) > 200, `${png.readUInt32BE(16)} px wide`);
});

test('the settings of the file stay, and the page takes over a change of them', async () => {
  const appState = { viewBackgroundColor: '#fff9db', gridSize: 10, gridStep: 4, gridModeEnabled: true };
  await draw('grid', [{ id: 'a', label: 'A', x: 0, y: 0 }]);
  write('grid', { ...sceneOf('grid'), appState });
  await open('grid');
  write('grid', { ...sceneOf('grid'), appState: { ...appState, gridSize: 30 } });
  await wait(600);
  await drawBox();
  await until(() => read('grid').length === 3, 'saved');
  assert.deepEqual(sceneOf('grid').appState, { ...appState, gridSize: 30 });
});

test('the agent changes a shape again while the page cannot save', async () => {
  await draw('twice', [{ id: 'a', label: 'A', x: 0, y: 0 }]);
  await open('twice');
  const refuse = (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 503, json: { code: 'write' } }) : route.fallback());
  await context.route('**/api/file?*', refuse);
  const scene = sceneOf('twice');
  const withText = (text) => write('twice', { ...scene, elements: [...scene.elements, { id: 'hand', type: 'text', x: 0, y: 300, text }] });
  withText('First');
  await until(async () => (await page.textContent('#state')).startsWith('Not saved'), 'the save failed');
  withText('Second');
  await wait(700);
  await context.unroute('**/api/file?*', refuse);
  await drawBox();
  await isSaved();
  assert.equal(read('twice').find((e) => e.id === 'hand').text, 'Second');
});

test('the agent writes a drawing while the page opens it', async () => {
  await draw('early', [{ id: 'a', x: 0, y: 0 }]);
  await rowOf('early').waitFor();
  const scene = sceneOf('early');
  await rowOf('early').locator('.main').click();
  for (let n = 1; n <= 8; n++) {
    write('early', { ...scene, elements: [{ ...scene.elements[0], x: n * 10 }] });
    await wait(40);
  }
  await until(() => isReady('early'), 'open');
  await drawBox();
  await until(() => read('early').length === 2, 'saved');
  assert.equal(read('early').find((e) => e.id === 'a').x, 80);
  await isSaved();
});

test('a deleted file comes back with the next change', async () => {
  await draw('deleted', [{ id: 'a', x: 0, y: 0 }]);
  await open('deleted');
  fs.rmSync(file('deleted'));
  await until(async () => (await page.textContent('#state')).includes('gone'), 'the page says so');
  await drawBox();
  await until(() => read('deleted').length === 2, 'written again');
});

test('a hostile drawing loads nothing and runs nothing', async () => {
  const evil = "fetch('https://example.com/x')";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><image href="https://example.com/a.png" width="9" height="9"/><script>${evil}</script></svg>`;
  const elements = [
    { type: 'embeddable', id: 'video', x: 0, y: 0, width: 400, height: 240, link: 'https://www.youtube.com/watch?v=x' },
    { type: 'iframe', id: 'frame', x: 0, y: 300, width: 300, height: 150, link: 'https://example.com/', customData: { generationData: { status: 'done', html: `<script>${evil}</script>` } } },
    { type: 'rectangle', id: 'link', x: 500, y: 0, width: 200, height: 80, link: 'javascript:document.title="run"' },
    { type: 'image', id: 'picture', x: 500, y: 200, width: 100, height: 100, fileId: 'f1', status: 'saved' },
    { type: 'text', id: 'words', x: 500, y: 350, text: '<img src=x onerror="document.title=\'run\'">' },
  ];
  const files = { f1: { id: 'f1', mimeType: 'image/svg+xml', dataURL: `data:image/svg+xml;base64,${btoa(svg)}`, created: 1 } };
  write('hostile', { elements, files });
  await add('hostile');
  await open('hostile');
  await wait(1000);
  await agent('', 'view', file('hostile'));
  assert.notEqual(await page.title(), 'run');
});

test('a drawing of the agent opens by itself only when no other one is open', async () => {
  const first = (await page.evaluate(() => document.body.dataset.ready));
  await draw('waits', [{ id: 'a', label: 'A', x: 0, y: 0 }]);
  await rowOf('waits').locator('.new').waitFor();
  assert.equal(await page.evaluate(() => document.body.dataset.ready), first);
  await open('waits');
  assert.equal(await rowOf('waits').locator('.new').count(), 0);
  await rowOf('waits').hover();
  await rowOf('waits').locator('button[title^="Take off"]').click();
  await until(() => page.locator('#message').isVisible(), 'nothing is open');
  await until(async () => (await rowOf('waits').count()) === 0, 'it is off the list');
  assert.ok(fs.existsSync(file('waits')));
  const { out } = await agent('', 'add', file('waits'));
  assert.match(out, /It is open/);
  await until(() => isReady('waits'), 'it opens');
});

test('dropping the open drawing keeps the last change', async () => {
  await open('waits');
  const count = read('waits').length;
  await drawBox();
  await rowOf('waits').hover();
  await rowOf('waits').locator('button[title^="Take off"]').click();
  await until(() => read('waits').length === count + 1, 'saved');
  await until(async () => (await rowOf('waits').count()) === 0, 'it is off the list');
});

test('Open finds the drawings of the project, and takes a full path from elsewhere', async () => {
  const elsewhere = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'excalidraw-far-'));
  const far = path.join(elsewhere, 'far.excalidraw');
  fs.writeFileSync(far, JSON.stringify({ type: 'excalidraw', elements: [{ id: 'f', type: 'rectangle', x: 0, y: 0, width: 100, height: 50 }] }));
  try {
    assert.equal((await agent('', 'add', far)).code, 1);
    await page.click('#open');
    await page.locator('#found li').first().waitFor();
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'open.png') });
    await page.keyboard.type('draw wai');
    await until(async () => (await page.locator('#found li').count()) === 1, 'one is found');
    await page.keyboard.press('Enter');
    await until(() => isReady('waits'), 'it opens');
    assert.equal(await page.locator('#find').isVisible(), false);
    await page.click('#open');
    await page.locator('#found li').first().waitFor();
    await page.fill('#find input', `"${path.join(elsewhere, 'no.excalidraw')}"`);
    await page.keyboard.press('Enter');
    await until(async () => (await page.textContent('#find p')).includes('no such file'), 'it says so');
    await page.fill('#find input', `"${far}"`);
    await page.keyboard.press('Enter');
    await until(() => isReadyAt(far), 'the far one opens');
    assert.equal((await agent('', 'view', far)).code, 0);
    assert.match((await agent('', 'list')).out, /\* .*far\.excalidraw/);
  } finally {
    await agent('', 'open', file('checkout'));
    await until(() => isReady('checkout'), 'the agent opens another one');
    fs.rmSync(elsewhere, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('copy the full path, from the row and from the header', async () => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const copied = () => page.evaluate(() => navigator.clipboard.readText());
  await rowOf('flow').hover();
  await rowOf('flow').locator('.copy').click();
  await rowOf('flow').locator('.copy.done').waitFor();
  assert.equal(await copied(), file('flow'));
  await page.click('#copy');
  await until(async () => (await copied()) === file('checkout'), 'the path of the open one');
});

test('New makes a drawing in the folder of the setting and opens it', async () => {
  await page.click('#new');
  await until(async () => (await page.inputValue('#name input')) === 'drawing-1', 'a free name');
  await wait(100);
  await page.keyboard.press('Enter');
  await until(() => isReady('drawing-1'), 'it opens');
  assert.equal(await page.locator('#name').isVisible(), false);
  await page.click('#new');
  await until(async () => (await page.inputValue('#name input')) === 'drawing-2', 'the next free name');
  await wait(100);
  await page.keyboard.type('plans/roadmap');
  await page.keyboard.press('Enter');
  await until(() => isReady('plans/roadmap'), 'the typed name opens');
});

test('light and dark', async () => {
  await open('checkout');
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await until(() => page.evaluate((dark) => document.querySelector('.excalidraw').classList.contains('theme--dark') === dark, colorScheme === 'dark'), colorScheme);
    await wait(300);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `page-${colorScheme}.png`) });
  }
});

test('no remote request, and no error in the page', () => {
  assert.deepEqual(remote, []);
  assert.deepEqual(errors, []);
});
