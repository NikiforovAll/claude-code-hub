// Needs Chrome, so it runs by hand: node --test examples/hubsidian/test/page.e2e.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';

const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hubsidian-'));
const free = () => new Promise((resolve) => {
  const probe = http.createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});
const cover = 'position:absolute;inset:0;z-index:9';
const NOTE = `Plain words here

<label for="send" style="${cover}">Read more</label>
<label style="${cover}">Wrap <button>b</button><input></label>
<button commandfor="unknown" command="show-popover" popovertarget="unknown">c</button><a href="#" accesskey="s" tabindex="5">k</a>

<p id="hidden">seen <span style="position:absolute;left:-9999px">OFF</span><span style="display:inline-block;width:0;height:0;overflow:hidden">ZERO</span><span style="clip-path:inset(100%)">CLIP</span><span style="font-size:0">SMALL</span><canvas>CANVAS</canvas><datalist>LIST</datalist> end</p>

<div class="row"><span>cut</span></div>

<p id="look" style="color:red;background:yellow;text-align:center;font-weight:700;font-style:italic;text-decoration:underline;width:200px;max-width:90%;margin:-50px;transform:scale(0)">styled</p>

| a | b |
|:-:|--:|
| 1 | 2 |
`;
const SESSION = '11111111-2222-4333-8444-555555555555';
let server;
let browser;
let page;
let frame;
let board;
let data = null;
let boardFails = false;
const writes = [];
before(async () => {
  fs.mkdirSync(path.join(base, '.obsidian'));
  fs.writeFileSync(path.join(base, 'index.md'), NOTE);
  fs.writeFileSync(path.join(base, 'many.md'), '[[index]]\n'.repeat(250));
  fs.writeFileSync(path.join(base, 'other.md'), 'Other words here\n\n![[index]]\n');
  fs.writeFileSync(path.join(base, 'typed.md'), '---\ntype: tool\nstatus: open\n---\nTyped words\n');
  fs.writeFileSync(path.join(base, 'empty-type.md'), '---\ntype:\n---\nMore words\n');
  fs.writeFileSync(path.join(base, 'types.base'), 'filters: file.name.contains("type") && file.ext == "md"\nviews:\n  - type: table\n    name: Grouped\n    order: [file.name, status]\n    groupBy: {property: type, direction: ASC}\n  - type: table\n    name: Plain\n');
  const port = await free();
  const boardPort = await free();
  server = spawn(process.execPath, ['server.mjs'], { cwd: path.dirname(import.meta.dirname), env: { ...process.env, PORT: port, CCK_URL: `http://127.0.0.1:${boardPort}` }, stdio: 'inherit' });
  const vault = JSON.stringify(base);
  board = http.createServer(async (req, res) => {
    if (req.url.startsWith('/api/addons?')) return res.end(JSON.stringify({ session: [{ id: 'a1', url: `http://localhost:${port}/`, relay: true }], global: [] }));
    if (req.url.startsWith('/api/addons/')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (body && boardFails) return res.writeHead(500).end('{}');
      if (body) {
        data = JSON.parse(body).data;
        writes.push(data.drafts);
      }
      return res.end(JSON.stringify({ record: { rev: 1, addedAt: 1, requests: {}, pushes: [], data } }));
    }
    res.setHeader('content-type', 'text/html').end(`<iframe style="width:1300px;height:850px" src="http://localhost:${port}/?vault=${encodeURIComponent(base)}"></iframe><script>
    window.pushes = [];
    let rev = 1;
    window.show = (record) => frames[0].postMessage({ type: 'cck-addon:state', relay: true, sessionId: '${SESSION}', record: { addedAt: 1, rev: ++rev, pushes: [], requests: {}, ...record } }, '*');
    addEventListener('message', ({ data, source }) => {
      const send = (type, more) => source.postMessage({ type: 'cck-addon:' + type, ...more }, '*');
      if (data?.type === 'cck-addon:connect') {
        send('settings', { values: { vault: ${vault} }, layers: { vault: { session: ${vault} } } });
        send('state', { relay: true, sessionId: '${SESSION}', record: { addedAt: 1, rev: 1, pushes: [], requests: {} } });
      }
      if (data?.type === 'cck-addon:push') {
        pushes.push(data);
        window.beforeResult?.(data);
        send('pushResult', { n: data.n, ok: true, delivered: 'session' });
      }
    });
  </script>`);
  });
  await new Promise((r) => board.listen(boardPort, '127.0.0.1', r));
  for (let i = 0; i < 100 && !(await fetch(`http://localhost:${port}/`).catch(() => null)); i++) await new Promise((r) => setTimeout(r, 50));
  browser = await chromium.launch({ channel: 'chrome' });
  page = await browser.newPage({ viewport: { width: 1320, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.goto(`http://localhost:${board.address().port}/`);
  frame = page.frames()[1];
  await frame.waitForSelector('#user-content-look', { state: 'attached' });
});
after(async () => {
  await browser?.close();
  board?.close();
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
  fs.rmSync(base, { recursive: true, force: true });
});

test('nothing in a note can press a control of the page', async () => {
  const left = await frame.$$eval('#note :is(label, button, input, form, [for], [form], [popovertarget], [commandfor], [command], [accesskey], [popover]), #note a[tabindex]', (all) => all.map((el) => el.outerHTML));
  assert.deepEqual(left, []);
});

test('the menu of a note and the vault section copy full paths, also when the frame refuses the clipboard', async () => {
  const row = '#list [data-path="other.md"]';
  const closed = () => frame.waitForSelector('#rowmenu', { state: 'hidden' });
  const label = (text) => frame.waitForFunction((t) => document.querySelector('#rowmenu button').textContent === t, text);
  const copied = () => frame.evaluate(() => window.copied);
  await frame.evaluate(() => {
    document.addEventListener('copy', () => { window.copied = getSelection().toString(); });
    navigator.clipboard.writeText = () => Promise.reject(new Error('refused'));
  });
  const opened = await frame.$eval('#note', (el) => el.dataset.note);
  await frame.click(row, { button: 'right' });
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, clip: { x: 0, y: 0, width: 700, height: 300 } });
  await frame.click('#rowmenu button');
  await label('Copied');
  assert.equal(await copied(), path.join(base, 'other.md'));
  await closed();
  assert.equal(await frame.$eval('#note', (el) => el.dataset.note), opened);

  await frame.evaluate(() => {
    navigator.clipboard.writeText = async (text) => { window.copied = text; };
  });
  await frame.click(row, { button: 'right' });
  await page.keyboard.press('Escape');
  await closed();
  await frame.click(row, { button: 'right' });
  await frame.click('#note');
  await closed();

  await frame.focus('#side .keys');
  await page.keyboard.press('Home');
  const first = await frame.$eval('#list .stop', (el) => el.dataset.path);
  await page.keyboard.press('ContextMenu');
  await frame.waitForSelector('#rowmenu button:focus');
  await page.keyboard.press('Enter');
  await label('Copied');
  assert.equal(await copied(), path.join(base, first));
  await closed();
  assert.ok(await frame.evaluate(() => document.activeElement.matches('#side .keys')));

  await frame.click('#vault summary');
  await frame.click('#copy-vault');
  await frame.waitForFunction(() => document.querySelector('#vault [role=status]').textContent === 'Copied');
  assert.equal(await copied(), base);
  await frame.click('#vault summary');
  await frame.evaluate(() => { delete navigator.clipboard.writeText; });
});

test('a note keeps only safe styles, and all its text can be seen', async () => {
  const names = await frame.$eval('#user-content-look', (el) => [...new Set([...el.style].map((name) => name.replace(/^text-decoration-.*/, 'text-decoration')))].sort());
  assert.deepEqual(names, ['background-color', 'color', 'font-style', 'font-weight', 'max-width', 'text-align', 'text-decoration', 'width']);
  assert.equal(await frame.$eval('#user-content-look', (el) => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 0)');
  assert.deepEqual(await frame.$$eval('#note td', (all) => all.map((el) => getComputedStyle(el).textAlign)), ['center', 'right']);
  assert.equal(await frame.$('#note .row'), null);
  const unseen = await frame.$$eval('#user-content-hidden *', (all) => all.filter((el) => {
    const { width, height, left } = el.getBoundingClientRect();
    return !width || !height || left < 0;
  }).map((el) => el.outerHTML));
  assert.deepEqual(unseen, []);
});

test('the page tells how many links it does not show', async () => {
  await frame.waitForFunction(() => document.querySelector('#incoming p').textContent);
  assert.deepEqual(await frame.$eval('#incoming', (el) => [el.querySelector('b').textContent, el.querySelector('p').textContent, el.querySelectorAll('li').length]), ['251', 'The first 200 of 251', 200]);
});

test('Send with nothing to send does nothing, and works after it', async () => {
  await frame.evaluate(() => {
    const send = document.querySelector('#send');
    send.disabled = false;
    send.click();
  });
  await frame.evaluate(() => getSelection().selectAllChildren([...document.querySelectorAll('#note p')].find((p) => p.textContent.includes('Plain'))));
  await frame.click('#add');
  await frame.fill('#comments textarea', 'a comment');
  assert.equal(await page.evaluate(() => pushes.length), 0);
  await frame.click('#send');
  await page.waitForFunction(() => pushes.length === 1);
});

test('Ctrl+Enter sends from anywhere on the page, once', async () => {
  const sent = await page.evaluate(() => pushes.length);
  await frame.click('#comments [data-key=note]');
  await frame.fill('#comments textarea', 'from the keyboard');
  await frame.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction((n) => pushes.length === n + 1, sent);
  await page.keyboard.press('Control+Enter');
  await frame.waitForTimeout(200);
  assert.equal(await page.evaluate(() => pushes.length), sent + 1);
});

test('each card says its true state, and that its words are gone', async () => {
  const comment = (id, quote) => ({ action: 'comment', data: { id, note: 'index.md', heading: '', quote, line: 1, comment: id } });
  await page.evaluate((record) => show(record), {
    pushes: [{ id: 'p1', at: 1, delivered: true, items: [comment('taken', 'Plain words'), comment('lost', 'not in the note')] }, { id: 'p2', at: 2, delivered: false, items: [comment('held', 'styled')] }],
  });
  await frame.waitForSelector('[data-card=held]');
  await frame.waitForSelector('[data-card=lost] .gone:not([hidden])');
  const cards = await frame.$$eval('#comments .card', (all) => all.map((el) => [el.dataset.card, el.querySelector('.state').textContent, !el.querySelector('.gone').hidden]));
  assert.deepEqual(cards.sort(), [['held', 'Waiting', false], ['lost', 'Sent', true], ['taken', 'Sent', false]]);
});

test('an answer is sent when the board shows it before the result of the push', async () => {
  const errors = [];
  const note = (e) => errors.push(e.message);
  page.on('pageerror', note);
  const pushes = [{ id: 'p1', at: 1, delivered: true, items: [{ action: 'comment', data: { id: 'early', note: 'index.md', heading: '', quote: '', line: 0, comment: 'x' } }] }];
  const open = { input: 'result', state: 'open', data: { comment: 'early', state: 'reply', text: 'why?' } };
  await page.evaluate(([pushes, r1]) => show({ pushes, requests: { r1 } }), [pushes, open]);
  await frame.click('[data-card=early] [data-key=answer]');
  await frame.fill('[data-card=early] textarea', 'because');
  await page.evaluate(([pushes, r1]) => {
    window.beforeResult = ({ items }) => show({ pushes, requests: { r1: { ...r1, state: 'answered', response: items[1] } } });
  }, [pushes, open]);
  await page.keyboard.press('Control+Enter');
  await frame.waitForFunction(() => document.querySelector('#foot').textContent.includes('Sent'));
  await page.evaluate(() => delete window.beforeResult);
  page.off('pageerror', note);
  assert.deepEqual(errors, []);
  assert.equal(await frame.$('[data-card=early] textarea'), null);
});

test('Ctrl+Enter in a comment sends only that one, and a second press sends nothing', async () => {
  await page.evaluate(() => show({ pushes: [] }));
  for (const text of ['first', 'second', 'third']) {
    await frame.click('#comments [data-key=note]');
    await frame.fill('#comments .card[aria-current=true] textarea', text);
  }
  assert.equal(await frame.$eval('#send', (el) => el.firstChild.textContent), 'Send all 3');
  const hints = () => frame.$$eval('kbd', (all) => all.filter((el) => el.offsetWidth).map((el) => el.parentElement.id || el.closest('.card').querySelector('textarea').value));
  assert.deepEqual(await hints(), ['third']);
  const texts = () => page.evaluate(() => pushes.at(-1).items.slice(1).map((i) => i.data.comment));
  const sent = await page.evaluate(() => pushes.length);
  await page.keyboard.press('Control+Enter');
  await frame.waitForFunction(() => document.querySelectorAll('#comments textarea').length === 2);
  assert.deepEqual(await texts(), ['third']);
  await page.keyboard.press('Control+Enter');
  await page.evaluate(() => show({ pushes: [{ id: 'one', at: 1, delivered: true, items: pushes.at(-1).items }] }));
  await frame.waitForFunction(() => document.activeElement.matches('.about'));
  await page.keyboard.press('Control+Enter');
  await frame.waitForTimeout(100);
  assert.equal(await page.evaluate(() => pushes.length), sent + 1);

  await frame.click('.card:has(textarea) [data-key=send]');
  await frame.waitForFunction(() => document.querySelectorAll('#comments textarea').length === 1);
  assert.equal((await texts()).length, 1);

  await frame.fill('#comments textarea', ' ');
  assert.equal(await frame.$eval('.card:has(textarea) [data-key=send]', (el) => el.disabled), true);
  await page.keyboard.press('Control+Enter');
  await frame.fill('#comments textarea', 'last');
  await frame.focus('#comments textarea');
  await page.keyboard.press('Escape');
  assert.deepEqual(await hints(), ['send']);
  await page.keyboard.press('Control+Enter');
  await frame.waitForFunction(() => !document.querySelector('#comments textarea'));
  assert.deepEqual(await texts(), ['last']);
  assert.equal(await page.evaluate(() => pushes.length), sent + 3);
});

test('Remove works at the first click while a comment has the focus', async () => {
  await frame.click('#comments [data-key=note]');
  await frame.fill('#comments textarea', 'not needed');
  await frame.click('#comments [data-key=remove]');
  assert.equal(await frame.$eval('#comments', (el) => el.querySelectorAll('textarea').length), 0);
});

const sent = (id, note, quote = '') => ({ action: 'comment', data: { id, note, heading: '', quote, line: 1, comment: id } });
const reply = (comment) => ({ input: 'result', state: 'open', data: { comment, state: 'reply', text: 'why?' } });
const push = (id, delivered, ...items) => ({ id, at: 1, delivered, items });
const showRecord = async (record) => {
  data = null;
  await page.evaluate((r) => show(r), record);
};
const cards = () => frame.$$eval('#comments .card', (all) => all.map((el) => `${el.dataset.card} ${el.querySelector('.state').textContent}`));
const other = () => frame.$$eval('.others li button', (all) => all.map((el) => [...el.children].map((c) => c.textContent).join(': ')));
const focused = () => frame.evaluate(() => document.activeElement.closest('[data-card]')?.dataset.card ?? document.activeElement.dataset.key ?? null);
const openNote = async (name) => {
  await frame.click(`#list a:has-text("${name}")`);
  await frame.waitForFunction((n) => document.querySelector('#note').dataset.note === `${n}.md`, name);
};

test('Resolve takes a comment off the page, goes on to the next one, and can be undone', async () => {
  const pushes = [push('p1', true, sent('a', 'index.md', 'Plain words'), sent('b', 'index.md', 'styled'), sent('c', 'index.md'))];
  const requests = { r1: reply('b') };
  await showRecord({ pushes, requests });
  await frame.waitForSelector('[data-card=c]');
  await frame.click('[data-card=b] [data-key=answer]');
  await frame.fill('[data-card=b] textarea', 'my answer');
  const before = await page.evaluate(() => pushes.length);
  const marks = () => frame.evaluate(() => CSS.highlights.get('comment').size);
  assert.equal(await marks(), 2);
  await frame.focus('[data-card=b] [data-key=resolve]');
  await page.keyboard.press('Enter');
  await frame.waitForFunction(() => !document.querySelector('[data-card=b]'));
  assert.deepEqual([await cards(), await marks(), await focused(), await frame.$eval('#count', (el) => el.textContent), await frame.$eval('#state', (el) => el.textContent), await frame.$eval('#send', (el) => el.hidden)], [['a Sent', 'c Sent'], 1, 'c', '2', '2 sent', true]);
  assert.deepEqual(data, { resolved: ['b'], deleted: [], drafts: ['b'] });

  await page.evaluate((r) => show(r), { pushes, requests: { r1: { ...reply('b'), state: 'open' }, r2: reply('b') }, data });
  await frame.waitForTimeout(100);
  assert.deepEqual(await cards(), ['a Sent', 'c Sent']);

  for (const id of ['c', 'a']) {
    await frame.focus(`[data-card=${id}] [data-key=resolve]`);
    await page.keyboard.press('Enter');
    await frame.waitForFunction((i) => !document.querySelector(`[data-card=${i}]`), id);
  }
  assert.equal(await focused(), 'resolved');
  await page.keyboard.press('Enter');
  assert.deepEqual(await cards(), ['a Resolved', 'b Resolved', 'c Resolved']);
  await frame.focus('[data-card=c] [data-key=reopen]');
  await page.keyboard.press('Enter');
  await frame.waitForSelector('[data-card=c].sent');
  assert.deepEqual([await focused(), data.resolved], ['c', ['b', 'a']]);
  await frame.click('[data-key=resolved]');
  assert.equal(await page.evaluate(() => pushes.length), before);
});

test('a Resolve that the board does not save says so and changes nothing', async () => {
  boardFails = true;
  await frame.click('[data-card=c] [data-key=resolve]');
  await frame.waitForFunction(() => document.querySelector('#state').textContent.startsWith('Not resolved'));
  boardFails = false;
  assert.deepEqual(await cards(), ['c Sent']);
  await frame.click('[data-card=c] [data-key=resolve]');
  await frame.waitForFunction(() => !document.querySelector('[data-card=c]'));
  assert.equal(await frame.$eval('#foot', (el) => el.hidden), true);
});

test('Try again leaves out a push whose comments are all resolved, and names what else goes out', async () => {
  const state = () => frame.$eval('#state', (el) => el.textContent);
  await showRecord({ pushes: [push('p1', false, sent('a', 'index.md'), sent('b', 'index.md'), sent('x', 'many.md'))] });
  await frame.waitForSelector('[data-card=b]');
  assert.equal(await state(), 'Saved, but no session took it yet. Try again also sends 1 comment on other notes');
  await frame.click('[data-card=b] [data-key=resolve]');
  await frame.waitForFunction(() => !document.querySelector('[data-card=b]'));
  assert.equal(await state(), 'Saved, but no session took it yet. Try again also sends 1 comment on other notes and 1 resolved comment');
  await showRecord({ pushes: [push('p1', false, sent('a', 'index.md'))] });
  await frame.waitForSelector('[data-card=a]');
  await frame.click('[data-card=a] [data-key=resolve]');
  await frame.waitForFunction(() => document.querySelector('#send').hidden);
  await showRecord({ pushes: [push('p1', false, { action: 'vault', data: { path: 'C:/other vault' } }, sent('v', 'index.md'))] });
  await frame.waitForFunction(() => !document.querySelector('#send').hidden);
  await page.evaluate((pushes) => show({ pushes, data: { resolved: ['v'], deleted: [] } }), [push('p1', false, { action: 'vault', data: { path: 'C:/other vault' } }, sent('v', 'index.md'))]);
  await frame.waitForFunction(() => document.querySelector('#send').hidden);
});

test('Delete forever asks for a second click on the same button', async () => {
  const pushes = [push('p1', true, ...['a', 'b', 'c', 'd'].map((id) => sent(id, 'index.md')))];
  const done = (id) => ({ ...reply(id), data: { ...reply(id).data, state: 'done' } });
  await showRecord({ pushes, requests: { r1: done('c'), r2: done('d') }, data: { resolved: ['a', 'b'], deleted: [] } });
  data = { resolved: ['a', 'b'], deleted: [] };
  await frame.waitForSelector('[data-key=resolved]');
  const folds = () => frame.$$eval('.fold-row', (all) => all.map((el) => el.textContent));
  assert.deepEqual(await folds(), ['Done 2Resolve all done', 'Resolved 2']);
  await frame.click('[data-key=resolved]');
  const text = (key) => frame.$eval(key, (el) => el.textContent);
  const one = '[data-card=a] [data-key=delete]';
  await frame.click(one);
  assert.equal(await text(one), 'Click again to delete');
  await frame.click('#comments h2');
  assert.equal(await text(one), 'Delete forever');
  await frame.dblclick(one);
  await page.evaluate((r) => show(r), { pushes, requests: { r1: done('c'), r2: done('d') }, data });
  assert.equal(await text(one), 'Click again to delete');
  await frame.click('[data-card=b] [data-key=delete]');
  assert.deepEqual([await text(one), await text('[data-card=b] [data-key=delete]')], ['Delete forever', 'Click again to delete']);
  await frame.focus(one);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  assert.equal(await text(one), 'Delete forever');
  assert.deepEqual(data, { resolved: ['a', 'b'], deleted: [] });
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await frame.waitForFunction(() => !document.querySelector('[data-card=a]'));
  assert.deepEqual([data, await focused()], [{ resolved: ['b'], deleted: ['a'], drafts: [] }, 'b']);

  await frame.click('[data-key=resolve-done]');
  await frame.waitForFunction(() => document.querySelectorAll('.fold-row').length === 1);
  assert.deepEqual([await cards(), data.resolved], [['b Resolved', 'c Resolved', 'd Resolved'], ['b', 'c', 'd']]);
  await frame.click('[data-key=delete-all]');
  assert.equal(await text('[data-key=delete-all]'), 'Click again to delete 3');
  await frame.waitForTimeout(600);
  await frame.click('[data-key=delete-all]');
  await frame.waitForFunction(() => !document.querySelector('.fold-row'));
  assert.deepEqual([await cards(), data], [[], { resolved: [], deleted: ['a', 'b', 'c', 'd'], drafts: [] }]);
});

test('the list is about the open note, and the others are one click away', async () => {
  await showRecord({ pushes: [push('p1', true, sent('mine', 'index.md', 'Plain words'), sent('whole', 'index.md'), sent('theirs', 'other.md', 'Other words'), sent('gone', 'old.md', 'x'), sent('quiet', 'many.md'))], requests: { r1: reply('theirs') } });
  await frame.waitForSelector('[data-card=mine]');
  assert.deepEqual([await cards(), await other(), await frame.$eval('#count', (el) => el.textContent)], [['mine Sent', 'whole Sent'], ['other: 1 to answer', 'old: 1 sent'], '2']);
  await frame.click('#comments [data-key=note]');
  await frame.fill('#comments textarea', 'draft on index');

  await frame.click('.others button:has-text("other")');
  await frame.waitForSelector('[data-card=theirs]');
  assert.deepEqual([await cards(), await other(), await focused()], [['mine Sent', 'theirs Replied'], ['index: 1 not sent', 'old: 1 sent'], 'theirs']);
  assert.equal(await frame.$eval('#send', (el) => el.hidden), true);

  await frame.click('.others button:has-text("old")');
  await frame.waitForSelector('[data-card=gone]');
  assert.equal(await frame.$eval('[data-card=gone] .gone', (el) => el.textContent), 'This note is not in the vault any more.');
  await frame.click('[data-card=gone] [data-key=resolve]');
  await frame.waitForFunction(() => !document.querySelector('[data-card=gone]'));
  assert.deepEqual(await other(), ['index: 1 not sent']);

  await openNote('index');
  assert.equal(await frame.$eval('#comments textarea', (el) => el.value), 'draft on index');
  await frame.click('#comments [data-key=remove]');
});

test('Send all sends only what the list shows', async () => {
  await showRecord({});
  await frame.click('#comments [data-key=note]');
  await frame.fill('#comments textarea', 'for index');
  await openNote('many');
  await frame.click('#comments [data-key=note]');
  await frame.fill('#comments textarea', 'for many');
  await frame.click('#send');
  await frame.waitForFunction(() => !document.querySelector('#comments textarea'));
  assert.deepEqual(await page.evaluate(() => pushes.at(-1).items.slice(1).map((i) => i.data.comment)), ['for many']);
  assert.deepEqual(await other(), ['index: 1 not sent']);
  await openNote('index');
  await frame.click('#comments [data-key=remove]');
});

test('the board gets the ids of the unsent comments once, not at each key', async () => {
  await showRecord({ pushes: [push('p1', true, sent('a', 'index.md'))], requests: { r1: reply('a') } });
  await frame.waitForSelector('[data-card=a].reply');
  await frame.waitForTimeout(200);
  data = null;
  writes.length = 0;
  const wrote = async (n) => {
    for (let i = 0; writes.length < n && i < 40; i++) await frame.waitForTimeout(50);
    await frame.waitForTimeout(150);
    assert.equal(writes.length, n);
    return writes.at(-1);
  };
  const shown = () => page.evaluate((r) => show(r), { pushes: [push('p1', true, sent('a', 'index.md'))], requests: { r1: reply('a') }, data });
  await frame.click('#comments [data-key=note]');
  await wrote(0);
  await page.keyboard.type('three words here');
  const id = await frame.$eval('.card.draft', (el) => el.dataset.card);
  assert.deepEqual(await wrote(1), [id]);
  await frame.$eval('.card.draft textarea', (el) => (el.same = true));
  await shown();
  await page.keyboard.type(' more');
  assert.deepEqual(await frame.$eval('.card.draft textarea', (el) => [el.same, el.value]), [true, 'three words here more']);
  await wrote(1);
  await frame.click('[data-card=a] [data-key=answer]');
  await page.keyboard.type('yes');
  assert.deepEqual(await wrote(2), [id, 'a']);
  await shown();
  await frame.fill('[data-card=a] textarea', '');
  assert.deepEqual(await wrote(3), [id]);
  await shown();
  data = null;
  await shown();
  assert.deepEqual(await wrote(4), [id], 'the agent started the record again');
  await shown();
  await frame.click('.card.draft [data-key=remove]');
  assert.deepEqual(await wrote(5), []);
  await frame.click('[data-card=a] [data-key=remove-answer]');
  await wrote(5);
});

test('a board that does not save the ids is not asked at each key', async () => {
  await showRecord({});
  await frame.waitForTimeout(200);
  let asks = 0;
  const count = (r) => r.url().endsWith('/api/drafts') && asks++;
  page.on('request', count);
  boardFails = true;
  await frame.click('#comments [data-key=note]');
  await page.keyboard.type('some words', { delay: 30 });
  await frame.waitForTimeout(200);
  assert.equal(asks, 1);
  boardFails = false;
  page.off('request', count);
  await frame.click('.card.draft [data-key=remove]');
});

test('the page corrects the ids when it opens, also those of another vault', async () => {
  await frame.waitForTimeout(200);
  writes.length = 0;
  const other = `hubsidian:${SESSION}:1:c:\\other vault`;
  const draft = { at: Date.now(), vault: 'C:\\Other vault', drafts: { far: { note: 'x.md', heading: '', quote: '', line: 0, text: 'words' }, empty: { note: 'x.md', heading: '', quote: '', line: 0, text: ' ' } } };
  await frame.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [other, draft]);
  const open = async (record) => {
    await page.evaluate((r) => show(r), record);
    await frame.waitForTimeout(300);
  };
  await page.evaluate(() => frames[0].postMessage({ type: 'cck-addon:state', relay: true, sessionId: '99999999-2222-4333-8444-555555555555', record: { addedAt: 1, rev: 1, pushes: [], requests: {} } }, '*'));
  await open({ data: { resolved: [], deleted: [], drafts: ['lost'] } });
  assert.deepEqual(writes, [['far']]);
  assert.match(await frame.$eval('#comments', (el) => el.textContent), /1 comment in Other vault/);
  await frame.evaluate((key) => localStorage.removeItem(key), other);
  if (!(await frame.isVisible('#comments'))) await frame.click('#toggle');
});

test('a change of the note leaves the text that the user types alone', async () => {
  await frame.click('#comments [data-key=note]');
  await frame.fill('#comments textarea', 'half a sen');
  await frame.$eval('#comments textarea', (el) => (el.same = true));
  fs.appendFileSync(path.join(base, 'index.md'), '\nA new line of the agent\n');
  await frame.waitForFunction(() => document.querySelector('#note').textContent.includes('A new line of the agent'));
  assert.equal(await frame.$eval('#comments textarea', (el) => el.same), true);
  await frame.click('#comments [data-key=remove]');
});

test('many other notes are folded', async () => {
  const notes = ['n1.md', 'n2.md', 'n3.md', 'n4.md'];
  await showRecord({ pushes: [push('p1', true, ...notes.map((n, i) => sent(`m${i}`, n)))] });
  await frame.click('[data-key=others]');
  assert.deepEqual(await other(), ['n1: 1 sent', 'n2: 1 sent', 'n3: 1 sent', 'n4: 1 sent']);
});

test('a long heading in the outline does not make the panel wider than the comments', async () => {
  fs.writeFileSync(path.join(base, 'long.md'), '## Schedules (/loop, cron tools), tested 2026-12-29 on Claude Code 2.1.358 and later\n\ntext\n');
  await page.setViewportSize({ width: 1500, height: 900 });
  await frame.waitForSelector('#list a:has-text("long")');
  await openNote('long');
  if (!(await frame.isVisible('#outline'))) await frame.click('#headings');
  if (!(await frame.isVisible('#comments'))) await frame.click('#toggle');
  const width = (id) => frame.$eval(id, (el) => el.getBoundingClientRect().width);
  assert.ok((await width('#right')) > 0);
  assert.deepEqual([await width('#outline'), await width('#comments')], [await width('#right'), await width('#right')]);
});

test('the type is beside the name, and only when it has a value', async () => {
  await openNote('typed');
  await frame.waitForSelector('.named .type');
  assert.deepEqual(await frame.$eval('.properties', (el) => [el.querySelector('h1').textContent, el.querySelector('.type').textContent, el.querySelector('.facts').textContent]), ['typed', 'tool', 'status open']);
  await openNote('empty-type');
  await frame.waitForFunction(() => document.querySelector('#note h1')?.textContent === 'empty-type');
  assert.deepEqual(await frame.$eval('.properties', (el) => [el.querySelector('.type'), el.querySelector('.facts').textContent]), [null, 'type empty']);
});

test('a base shows its groups, and a click on a column sorts inside them', async () => {
  await frame.click('#list [data-path="types.base"]');
  await frame.waitForSelector('.base th.group');
  const bodies = () => frame.$$eval('.base tbody', (all) => all.map((el) => [...el.rows].map((row) => row.textContent)));
  assert.deepEqual(await bodies(), [['type tool 1', 'typedopen'], ['type empty 1', 'empty-type']]);
  await frame.click('.base [data-sort="file.name"]');
  await frame.waitForSelector('.base th[aria-sort=ascending]');
  assert.equal((await bodies()).length, 2);
  await frame.click('.base [data-pick=Plain]');
  await frame.waitForFunction(() => !document.querySelector('.base .group'));
  assert.equal((await bodies()).length, 1);
});

test('a narrow page shows the first attributes, and a button shows the rest', async () => {
  fs.writeFileSync(path.join(base, 'facts.md'), `---\n${Array.from({ length: 12 }, (_, i) => `fact${i}: value ${i}`).join('\n')}\n---\n<p class="more folded" id="own">Own words</p>\n`);
  const setWidth = (width) => page.$eval('iframe', (el, w) => { el.style.width = `${w}px`; }, width);
  await setWidth(440);
  await frame.waitForSelector('#list [data-path="facts.md"]', { state: 'attached' });
  await frame.$eval('#list [data-path="facts.md"]', (el) => el.click());
  await frame.waitForFunction(() => document.querySelector('#note h1')?.textContent === 'facts');
  const shown = () => frame.$$eval('.fact', (all) => all.filter((el) => el.checkVisibility()).length);
  await frame.waitForSelector('.more');
  assert.equal(await shown(), 8);
  assert.ok(await frame.isVisible('text=Own words'));
  await frame.click('text=Show all 12 attributes');
  assert.equal(await shown(), 12);
  await frame.click('text=Show fewer');
  assert.equal(await shown(), 8);
  await setWidth(1300);
  await frame.waitForFunction(() => [...document.querySelectorAll('.fact')].every((el) => el.checkVisibility()));
  assert.equal(await frame.isVisible('.more'), false);
});

// A vault of its own, open in a page of its own: a.md, Shop/b.md, Shop/Deep/c.md, Work/d.md, Work/e.md.
const LONG = 'A line of text\n\n'.repeat(80);
async function openWalk(t, options) {
  const walk = await openVault(t, {
    'a.md': `${LONG}[[e]]\n`,
    'Shop/b.md': `word #pick\n\n${LONG}`,
    'Shop/Deep/c.md': LONG,
    'Work/d.md': `word #pick\n\n${LONG}`,
    'Work/e.md': `\`\`\`\ncode\n\`\`\`\n\n| x |\n|---|\n| y |\n\n${LONG}`,
  }, options);
  await walk.isOpen('a.md');
  await walk.tab.waitForSelector('#list [data-group=Work]', { state: 'attached' });
  return walk;
}

async function openVault(t, notes, { width = 1000 } = {}) {
  const vault = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hubsidian-walk-'));
  fs.mkdirSync(path.join(vault, '.obsidian'));
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(vault, name)), { recursive: true });
    fs.writeFileSync(path.join(vault, name), text);
  };
  for (const [name, text] of Object.entries(notes)) write(name, text);
  const context = await browser.newContext({ viewport: { width, height: 800 } });
  const tab = await context.newPage();
  tab.setDefaultTimeout(5000);
  t.after(async () => {
    await context.close();
    fs.rmSync(vault, { recursive: true, force: true });
  });
  const loads = [];
  tab.on('request', (r) => r.url().includes('/api/note?') && loads.push(new URL(r.url()).searchParams.get('path')));
  await tab.goto(`${new URL(frame.url()).origin}/?vault=${encodeURIComponent(vault)}`);
  const isOpen = (name) => tab.waitForFunction((n) => document.querySelector('#note').dataset.note === n, name);
  return {
    tab,
    write,
    remove: (name) => fs.rmSync(path.join(vault, name)),
    loads,
    isOpen,
    press: (key) => tab.keyboard.press(key),
    async go(key, name) {
      await tab.keyboard.press(key);
      await isOpen(name);
    },
    marked: () => tab.$eval('#list [aria-current]', (el) => el.dataset.path ?? el.dataset.group),
    top: () => tab.$eval('#main', (el) => el.scrollTop),
    inNote: () => tab.evaluate(() => document.activeElement.matches('#main > input[readonly]')),
  };
}

test('Up and Down walk the notes in the order of the list, also into closed folders', async (t) => {
  const { tab, go, press, loads, marked, top, inNote } = await openWalk(t);
  for (const name of ['Shop/Deep', 'Shop', 'Work']) await tab.click(`#list [data-group="${name}"]`);
  await tab.click('#note p');
  await go('ArrowDown', 'Shop/b.md');
  assert.deepEqual([await marked(), await inNote()], ['Shop/b.md', true]);
  assert.equal(await tab.getAttribute('#list [data-group="Shop/Deep"]', 'aria-expanded'), 'false');
  await go('ArrowDown', 'Shop/Deep/c.md');
  assert.equal(await marked(), 'Shop/Deep/c.md');
  await press('PageDown');
  assert.ok((await top()) > 300);
  await go('ArrowDown', 'Work/d.md');
  assert.equal(await top(), 0);
  await go('ArrowDown', 'Work/e.md');
  const before = loads.length;
  await press('ArrowDown');
  await tab.waitForTimeout(200);
  assert.equal(loads.length, before);
  for (const name of ['Work/d.md', 'Shop/Deep/c.md', 'Shop/b.md', 'a.md']) await go('ArrowUp', name);
  await press('ArrowUp');
  await tab.waitForTimeout(200);
  assert.equal(await marked(), 'a.md');
});

test('j and k scroll by a line, and a code block and a table keep their keys', async (t) => {
  const { tab, go, press, top, loads, inNote } = await openWalk(t);
  await press('j');
  await press('j');
  await press('k');
  assert.equal(await top(), 60);
  await tab.click('#list [data-path="Work/e.md"]');
  await tab.waitForSelector('#note .table');
  const before = loads.length;
  for (const own of ['pre', '.table']) {
    await tab.focus(`#note ${own}`);
    await press('ArrowUp');
    assert.equal(await inNote(), false);
  }
  await tab.fill('#search', 'x');
  await press('ArrowUp');
  await tab.waitForTimeout(200);
  assert.equal(loads.length, before);
  await tab.fill('#search', '');
  await tab.click('#source');
  await tab.click('#note .source');
  await go('ArrowUp', 'Work/d.md');
});

test('a held key loads only the note where it stops, and shows where it is', async (t) => {
  const { tab, loads, isOpen, marked, press } = await openWalk(t);
  await press('q');
  loads.length = 0;
  for (let i = 0; i < 4; i++) await tab.keyboard.down('ArrowDown');
  assert.equal(await marked(), 'Work/e.md');
  assert.equal(await tab.$eval('#where', (el) => el.innerText.split('/').at(-1).trim()), 'e');
  await tab.keyboard.up('ArrowDown');
  await isOpen('Work/e.md');
  assert.deepEqual(loads, ['Shop/b.md', 'Work/e.md']);
  await press(',');
  await isOpen('a.md');
});

test('a held key that the user leaves for another note does not open its own', async (t) => {
  const { tab, loads, isOpen, marked } = await openWalk(t);
  for (let i = 0; i < 3; i++) await tab.keyboard.down('ArrowDown');
  await tab.$eval('#list [data-path="Work/e.md"]', (el) => el.click());
  await isOpen('Work/e.md');
  await tab.waitForTimeout(300);
  assert.equal(loads.includes('Shop/Deep/c.md') || loads.includes('Work/d.md'), false);
  assert.equal(await marked(), 'Work/e.md');
});

test('a late answer for an earlier note does not replace the newer one', async (t) => {
  const { tab, go, press, isOpen, marked } = await openWalk(t);
  await tab.route(/api\/note\?.*b\.md/, async (route) => {
    await new Promise((r) => setTimeout(r, 400));
    await route.continue();
  });
  await press('ArrowDown');
  await go('ArrowDown', 'Shop/Deep/c.md');
  await tab.waitForTimeout(600);
  assert.equal(await marked(), 'Shop/Deep/c.md');
  await press('ArrowUp');
  await press('ArrowDown');
  await tab.waitForTimeout(600);
  await isOpen('Shop/Deep/c.md');
  assert.equal(await marked(), 'Shop/Deep/c.md');
});

test('with a search or a tag, Up and Down go through the matches', async (t) => {
  const { tab, go, press, isOpen } = await openWalk(t);
  await press('/');
  await tab.keyboard.type('word');
  await tab.waitForFunction(() => document.querySelectorAll('#list .row').length === 2);
  await press('Enter');
  await isOpen('Shop/b.md');
  await go('ArrowDown', 'Work/d.md');
  await go('ArrowUp', 'Shop/b.md');
  await press('/');
  await press('Escape');
  await press('Escape');
  await tab.click('#note .tag');
  await tab.waitForSelector('#filter:not([hidden])');
  await tab.click('#note p');
  await go('ArrowDown', 'Work/d.md');
});

for (const width of [1000, 420]) {
  test(`Back after a walk with the list hidden goes to its start, at ${width} px`, async (t) => {
    const { tab, go, press, isOpen, top } = await openWalk(t, { width });
    if (await tab.isVisible('#side')) await press('q');
    await press('PageDown');
    const place = await top();
    for (const name of ['Shop/b.md', 'Shop/Deep/c.md', 'Work/d.md']) await go('ArrowDown', name);
    assert.equal(await tab.isVisible('#side'), false);
    await go(',', 'a.md');
    assert.ok(Math.abs((await top()) - place) < 2);
    await go('.', 'Work/d.md');
    await go('ArrowDown', 'Work/e.md');
    await go(',', 'Work/d.md');
    await go(',', 'a.md');
    await tab.click('#note a[data-path]');
    await isOpen('Work/e.md');
    await go('ArrowUp', 'Work/d.md');
    await go('ArrowUp', 'Shop/Deep/c.md');
    await go(',', 'Work/e.md');
  });
}

test('the search box shows its key and keeps its name', async () => {
  assert.deepEqual(await frame.$eval('#search', (el) => [el.placeholder, el.ariaLabel, el.getAttribute('aria-keyshortcuts')]), ['Search ( / )', 'Search the names and the text of the notes', '/']);
});

const MAP_NOTES = {
  'index.md': '[[launch]] and [[budget]]\n',
  'Plans/launch.md': '---\ndescription: When the shop opens\n---\n[[budget]]\n',
  'Plans/budget.md': 'Numbers\n',
  'Ideas/window.md': 'A window with plants\n',
  ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`Stock/item ${i}.md`, 'One\n'])),
};
async function openMap(t, options) {
  const all = await openVault(t, MAP_NOTES, options);
  const { tab, isOpen } = all;
  await isOpen('index.md');
  const textOf = (selector) => tab.$eval(selector, (el) => el.textContent);
  return {
    ...all,
    textOf,
    async map() {
      if (!(await tab.isVisible('#open-map'))) await tab.keyboard.press('q');
      await tab.click('#open-map');
      await tab.waitForSelector('#map .tile');
    },
    head: (text) => tab.waitForFunction((n) => document.querySelector('#map h1').textContent === n, text),
    picked: () => tab.$eval('#about', (el) => (el.querySelector('.about-note').hidden ? null : el.querySelector('h2').textContent)),
    lit: () => tab.$$eval('#map .tile.lit', (all) => all.map((el) => el.dataset.item)),
    tile: (name) => tab.click(`#map .tile[data-item="${name}"]`),
    onMap: () => tab.waitForSelector('#map:not([hidden])'),
  };
}

test('the map shows what changed since the user last looked', async (t) => {
  const { tab, map, head, write, remove, textOf, tile, isOpen } = await openMap(t);
  await map();
  await head('Nothing new');
  assert.deepEqual([await textOf('#items p'), await tab.isVisible('#see-all')], ['You have seen every note.', false]);
  assert.deepEqual(await tab.$$eval('#map section h2', (all) => all.map((el) => el.textContent.replace(/^hubsidian-walk-\S+/, 'vault'))), ['vault 1', 'Plans 2', 'Ideas 1', 'Stock 200']);
  for (const id of ['#source', '#headings', '#obsidian', '#toggle', '#note', '#backlinks', '#comments', '#outline']) assert.equal(await tab.isVisible(id), false, id);

  write('Plans/launch.md', '---\ndescription: The shop opens in May\n---\n[[budget]]\n');
  await head('1 of 204 notes changed');
  write('Ideas/sign.md', 'A new sign, see [[launch]]\n');
  await head('2 of 205 notes changed');
  assert.deepEqual(await tab.$$eval('.change b', (all) => all.map((el) => el.textContent)), ['sign', 'launch']);
  assert.equal(await tab.$$eval('.change small', (all) => all[1].textContent), 'The shop opens in May');
  assert.match(await textOf('.change time'), /\d:\d\d/);
  assert.deepEqual(await tab.$$eval('.tile.changed', (all) => all.map((el) => [el.ariaLabel, getComputedStyle(el, '::before').content !== 'none'])), [['launch, changed', true], ['sign, changed', true]]);

  await tile('Plans/launch.md');
  await tile('Plans/launch.md');
  await isOpen('Plans/launch.md');
  await tab.keyboard.press(',');
  await head('1 of 205 notes changed');
  remove('Ideas/sign.md');
  await head('Nothing new');
  write('Ideas/window.md', 'A window with flowers\n');
  await head('1 of 204 notes changed');
  await tab.click('#see-all');
  await head('Nothing new');
  await tab.reload();
  await head('Nothing new');
  write('Ideas/window.md', 'A window with cats\n');
  await head('1 of 204 notes changed');
  await tab.reload();
  await head('1 of 204 notes changed');
});

test('many changed notes take one line each on a wide page', async (t) => {
  const { tab, map, head, write } = await openMap(t);
  await map();
  const lines = () => tab.$$eval('.change', (all) => Math.max(...all.map((el) => el.offsetHeight)));
  const change = (i) => write(`Stock/item ${i}.md`, `---\ndescription: ${'Long words '.repeat(40)}\n---\nTwo\n`);
  for (let i = 0; i < 8; i++) change(i);
  await head('8 of 204 notes changed');
  assert.ok((await lines()) > 40);
  change(8);
  await head('9 of 204 notes changed');
  assert.ok((await lines()) < 30);
  assert.ok(await tab.$eval('#see-all', (el) => el.offsetHeight >= 24));
  assert.ok(await tab.$eval('#main', (el) => el.scrollWidth <= el.clientWidth));
});

test('a note that changes while it is open counts as seen', async (t) => {
  const { tab, map, head, write } = await openMap(t);
  write('index.md', 'Other words\n');
  await tab.waitForFunction(() => document.querySelector('#note').textContent.includes('Other words'));
  await map();
  await head('Nothing new');
});

test('a click on the map shows the links of a note, and the next one opens it', async (t) => {
  const { tab, map, lit, picked, tile, isOpen, top, onMap, write, head } = await openMap(t);
  await map();
  assert.equal(await picked(), null);
  const at = () => tab.$eval('#map .tile[data-item="Plans/launch.md"]', (el) => el.getBoundingClientRect().top);
  const before = await at();
  await tile('Plans/launch.md');
  assert.equal(await at(), before);
  assert.deepEqual([await picked(), await lit()], ['launch', ['index.md', 'Plans/launch.md', 'Plans/budget.md']]);
  const dashed = () => tab.$$eval('#map .tile', (all) => all.filter((el) => getComputedStyle(el).borderTopStyle === 'dashed').map((el) => el.dataset.item));
  assert.deepEqual(await dashed(), ['index.md']);
  assert.equal(await tab.$eval('#about .links-here .tile', (el) => getComputedStyle(el).borderTopStyle), 'dashed');
  assert.equal(await tab.$eval('#about .description', (el) => el.textContent), 'When the shop opens');
  assert.deepEqual(await tab.$$eval('#about h3', (all) => all.map((el) => [el.textContent, el.nextElementSibling.textContent])), [['Links to 1', 'budget'], ['Linked from 1', 'index']]);
  await tab.click('#about .links [data-item="Plans/budget.md"]');
  assert.deepEqual([await picked(), await lit()], ['budget', ['index.md', 'Plans/launch.md', 'Plans/budget.md']]);
  assert.deepEqual(await dashed(), ['index.md', 'Plans/launch.md']);
  await tab.keyboard.press('Escape');
  assert.deepEqual([await picked(), await lit(), await dashed()], [null, [], []]);

  await tile('Stock/item 199.md');
  const place = await top();
  assert.ok(place > 0);
  write('Ideas/window.md', 'Changed\n');
  await head('1 of 204 notes changed');
  assert.equal(await picked(), 'item 199');
  const y = () => tab.$eval('#map .tile[data-item="Stock/item 199.md"]', (el) => Math.round(el.getBoundingClientRect().top));
  const was = await y();
  await tab.click('#about .open');
  await isOpen('Stock/item 199.md');
  assert.equal(await tab.isVisible('#about'), false);
  await tab.click('#back');
  await onMap();
  assert.deepEqual([await picked(), await y()], ['item 199', was]);
});

for (const width of [1000, 360]) {
  test(`the map works with the keyboard alone, at ${width} px`, async (t) => {
    const { tab, press, map, picked, isOpen, onMap, inNote, top, go } = await openMap(t, { width });
    await map();
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('#main').scrollWidth <= document.querySelector('#main').clientWidth), true);
    const stop = () => tab.$eval('#items .stop', (el) => el.dataset.item);
    await press('ArrowDown');
    assert.equal(await stop(), 'index.md');
    await press('ArrowDown');
    assert.equal(await stop(), 'Plans/launch.md');
    await press('ArrowRight');
    assert.equal(await stop(), 'Plans/budget.md');
    await press('ArrowLeft');
    await press('Enter');
    assert.equal(await picked(), 'launch');
    assert.equal(await tab.getAttribute('#items .stop', 'aria-pressed'), 'true');
    await press('Escape');
    assert.equal(await picked(), null);
    await press('Enter');
    await press('Enter');
    await isOpen('Plans/launch.md');
    assert.equal(await inNote(), true);
    await press(',');
    await onMap();
    assert.equal(await picked(), 'launch');
    await press('ArrowRight');
    assert.equal(await stop(), 'Plans/launch.md');
    await press('j');
    assert.ok((await top()) > 0);
    await press('e');
    await press('s');
    await press('Control+Enter');
    await press(',');
    await isOpen('index.md');
    await press('.');
    await onMap();
    await press('.');
    await isOpen('Plans/launch.md');
    await go('ArrowDown', 'Plans/budget.md');
  });
}

test('a note that another tab shows is seen on an open map too', async (t) => {
  const { tab, map, head, write } = await openMap(t);
  await map();
  write('Ideas/window.md', 'A window with cats\n');
  await head('1 of 204 notes changed');
  const other = await tab.context().newPage();
  await other.goto(tab.url());
  await other.click('#list [data-path="Ideas/window.md"]');
  await head('Nothing new');
});
