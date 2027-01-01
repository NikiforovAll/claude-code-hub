import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { configFiles, isKnown } from '../obsidian.mjs';

const here = path.dirname(import.meta.dirname);
const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hubsidian-'));
const root = path.join(base, 'vault');
const cli = path.join(here, 'plugin/plugins/hubsidian/scripts/hubsidian.mjs');
const write = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  fs.writeFileSync(path.join(root, name), text);
};
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
let server;
let port;

before(async () => {
  write('.obsidian/app.json', '{}');
  write('index.md', '---\ndescription: d\n---\n[o](sub/Other%20%23%20🎉.md) ![[p.svg]]');
  write('sub/Other # 🎉.md', 'hello');
  write('p.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
  write('d.pdf', '%PDF-1.4');
  write('s.mp3', '0123456789');
  write('bin.md', Buffer.from([0, 1, 2]));
  fs.writeFileSync(path.join(base, 'secret.md'), 'secret');
  fs.writeFileSync(path.join(base, 'secret.png'), 'secret');
  fs.mkdirSync(path.join(base, 'vault2'));
  try {
    fs.symlinkSync(base, path.join(root, 'out'), 'junction');
  } catch {}
  port = await new Promise((resolve) => {
    const probe = http.createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  server = spawn(process.execPath, ['server.mjs'], { cwd: here, env: { ...process.env, PORT: port, HOME: base, USERPROFILE: base, APPDATA: path.join(base, 'config'), XDG_CONFIG_HOME: path.join(base, 'config') }, stdio: 'inherit' });
  for (let i = 0; i < 100; i++) {
    if (await call('/').then(() => true, () => false)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('The server did not start');
});
after(async () => {
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
  fs.rmSync(base, { recursive: true, force: true });
});

const call = (url, { headers = {}, method = 'GET' } = {}) =>
  new Promise((resolve, reject) => {
    http
      .request({ host: '127.0.0.1', port, path: url, method, headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
        let body = '';
        res.setEncoding('utf8').on('data', (c) => (body += c)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      })
      .on('error', reject)
      .end();
  });
const api = async (route, params = {}, options) => {
  const res = await call(`/api/${route}?${new URLSearchParams({ root, ...params })}`, options);
  return { ...res, json: res.headers['content-type']?.includes('json') ? JSON.parse(res.body) : null };
};

test('the page and its files are served, and nothing else', async () => {
  const page = await call('/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /script-src 'self';/);
  for (const own of ['/app/main.mjs', '/vendor/purify.es.mjs', '/plugin/plugins/hubsidian/lib/links.mjs', '/cck-addon.js', '/vendor/katex/katex.min.js', '/vendor/katex/katex.min.css']) assert.equal((await call(own)).status, 200, own);
  for (const other of ['/server.mjs', '/addon.json', '/app/../server.mjs', '/app/%2e%2e/server.mjs', '/app/..%2fserver.mjs', '/test/server.test.mjs', '/vendor/licenses/katex.txt', '/vendor/katex/fonts/../../README.md']) assert.equal((await call(other)).status, 404, other);
  const styles = await call('/vendor/katex/katex.min.css');
  const fonts = new Set([...styles.body.matchAll(/fonts\/[\w-]+\.woff2/g)].map(([font]) => font));
  assert.ok(fonts.size > 10);
  for (const font of fonts) assert.equal((await call(`/vendor/katex/${font}`)).headers['content-type'], 'font/woff2; charset=utf-8', font);
});

test('only this page can ask', async () => {
  assert.equal((await call('/', { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await api('files', {}, { headers: { Origin: 'http://evil.example' } })).status, 403);
  assert.equal((await api('files', {}, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await api('files', {}, { headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403);
  assert.equal((await api('files', {}, { method: 'POST' })).status, 405);
});

test('only a vault opens', async () => {
  for (const [bad, code] of [['', 'root'], ['vault', 'root'], [path.join(base, 'none'), 'folder'], [path.join(base, 'vault2'), 'vault'], ['\\\\host\\share', process.platform === 'win32' ? 'network' : 'root']]) {
    assert.equal((await api('files', { root: bad })).json.code, code, bad);
  }
});

test('the vaults of a project are found two levels down, not deeper, and not in hidden folders', async () => {
  const project = path.join(base, 'pro ject #1');
  const vault = (...at) => fs.mkdirSync(path.join(project, ...at, '.obsidian'), { recursive: true });
  const found = async (folder) => (await call(`/api/vaults?${new URLSearchParams({ project: folder })}`)).body;
  const inside = async () => JSON.parse(await found(project)).map((v) => v.inside);
  fs.mkdirSync(project);
  assert.deepEqual(await inside(), []);
  for (const at of [['docs', 'Größe'], ['notes'], ['a', 'b', 'deep'], ['.hidden'], ['node_modules', 'x']]) vault(...at);
  fs.mkdirSync(path.join(project, 'plain'));
  fs.writeFileSync(path.join(project, 'plain', '.obsidian'), 'a file');
  assert.deepEqual(await inside(), ['docs/Größe', 'notes']);
  vault();
  try {
    fs.symlinkSync(base, path.join(project, 'up'), 'junction');
    fs.symlinkSync(root, path.join(project, 'linked'), 'junction');
    assert.deepEqual(await inside(), ['', 'docs/Größe', 'linked', 'notes']);
  } catch (e) {
    if (e.code !== 'EPERM') throw e;
  }
  assert.equal(JSON.parse(await found(project))[0].path, project);
  const opened = async (...paths) => JSON.parse((await call(`/api/opened?${new URLSearchParams(paths.map((p) => ['path', p]))}`)).body);
  assert.deepEqual(await opened(root, path.join(base, 'vault2'), path.join(base, 'none'), 'x', '\\\\server\\share', project), [root, project]);
  assert.deepEqual(await opened(), []);
  for (const [bad, code] of [['', 'root'], ['x', 'root'], [path.join(base, 'none'), 'folder']]) assert.equal(JSON.parse(await found(bad)).code, code, bad);
});

test('notes, the list, backlinks and search', async () => {
  const note = await api('note', { path: 'sub/Other # 🎉.md' });
  assert.equal(note.json.text, 'hello');
  assert.ok((await api('outgoing', { path: 'index.md' })).json.results.some((l) => l.path === 'sub/Other # 🎉.md' && l.name === 'Other # 🎉'));
  assert.deepEqual((await api('mentions', { path: 'nothing.md' })).json, { total: 0, results: [] });
  assert.deepEqual((await api('backlinks', { path: 'sub/Other # 🎉.md' })).json.results.map((l) => [l.path, l.line]), [['index.md', 4]]);
  assert.deepEqual((await api('list')).json.map((g) => g.name), ['', 'sub']);
  assert.equal((await api('search', { q: 'HELLO' })).json.results[0].path, 'sub/Other # 🎉.md');
  assert.equal((await api('note', { path: 'bin.md' })).json.error, 'The file is not text');
});

test('the map has the time and the links of each note, and no bases', async () => {
  write('Maps/from.md', '---\ndescription: Start\n---\n[[to]] [[to|again]] [[from]] [[gone]] ![[s.mp3]] [[maps.base]]');
  write('Maps/to.md', 'End');
  write('Maps/maps.base', 'views: []');
  const groupOf = async () => (await api('map')).json.find((g) => g.name === 'Maps');
  for (let i = 0; i < 40 && (await groupOf())?.notes.length !== 2; i++) await new Promise((r) => setTimeout(r, 50));
  const { notes } = await groupOf();
  assert.deepEqual(notes.map(({ time, ...note }) => note), [{ path: 'Maps/from.md', name: 'from', description: 'Start', links: ['Maps/to.md'] }, { path: 'Maps/to.md', name: 'to', description: '', links: [] }]);
  assert.ok(notes.every(({ time }) => Math.abs(time - Date.now()) < 60_000));
  fs.rmSync(path.join(root, 'Maps'), { recursive: true });
  for (let i = 0; i < 40 && (await groupOf()); i++) await new Promise((r) => setTimeout(r, 50));
});

test('links to and from a note have a limit and a total, and a line counts once', async () => {
  const many = path.join(base, 'many');
  fs.mkdirSync(path.join(many, '.obsidian'), { recursive: true });
  fs.writeFileSync(path.join(many, 'a.md'), '');
  fs.writeFileSync(path.join(many, 'one line.md'), '[[a]] '.repeat(60_000));
  fs.writeFileSync(path.join(many, 'lines.md'), '[[a]]\n'.repeat(250));
  fs.writeFileSync(path.join(many, 'out.md'), Array.from({ length: 300 }, (_, i) => `[[gone ${i}]] [[gone ${i}]]`).join('\n'));
  const from = await api('backlinks', { root: many, path: 'a.md' });
  assert.deepEqual([from.json.total, from.json.results.length], [251, 200]);
  assert.ok(from.body.length < 100_000, `${from.body.length} bytes`);
  const to = (await api('outgoing', { root: many, path: 'out.md' })).json;
  assert.deepEqual([to.total, to.results.length], [300, 200]);
});

test('a base runs from its file or from a text', async () => {
  write('all.base', 'views: [{type: table, name: V, order: [file.name, file.size]}]\nfilters: file.ext == "mp3"');
  for (let i = 0; i < 40 && !(await api('files')).json.includes('all.base'); i++) await new Promise((r) => setTimeout(r, 50));
  const wanted = [{ path: 's.mp3', cells: [{ path: 's.mp3' }, 10] }];
  assert.deepEqual((await api('base', { path: 'all.base', from: 'all.base' })).json.rows, wanted);
  const block = (await api('base', { text: 'filters: file.name == "s.mp3"', from: 'index.md', max: 1 })).json;
  assert.deepEqual([block.total, block.missing, block.view], [1, undefined, 'Table']);
  const chain = `filters: 'file.name == "s.mp3" && file.size > 1 && file("p.svg").size > -1'`;
  assert.equal((await api('base', { text: chain, from: 'index.md' })).json.total, 1);
  assert.ok((await api('list')).json[0].notes.some((n) => n.name === 'all.base'));
  assert.equal((await api('search', { q: 'all.base' })).json.results[0].path, 'all.base');
  for (const bad of ['index.md', '../all.base', 'no.base']) assert.equal((await api('base', { path: bad })).status, 404, bad);
});

test('no file outside the vault is served, also not through a link', async () => {
  const files = (await api('files')).json;
  assert.ok(!files.some((f) => f.startsWith('out/')));
  for (const out of ['../secret.md', 'out/secret.md', path.join(base, 'secret.md'), 'sub/../../secret.md', '.obsidian/app.json']) assert.equal((await api('note', { path: out })).status, 404, out);
  for (const out of ['../secret.png', '..\\secret.png', 'out/secret.png', path.join(base, 'secret.png'), 'a\0.png']) assert.equal((await api('file', { path: out })).status, 404, out);
  assert.equal((await api('file', { path: 'index.md' })).status, 415);
});

test('Obsidian opens only a vault that it has in its list', async () => {
  const home = path.join(base, 'home');
  const list = (at, ...paths) => {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, JSON.stringify({ vaults: Object.fromEntries(paths.map((p, i) => [i, { path: p, ts: 1 }])) }));
  };
  const cases = {
    win32: ['C:\\Notes', [['c:/notes/', true], ['C:\\Notes\\sub', true], ['C:\\Notes2', false], ['C:\\', false], ['D:\\Notes', false]]],
    darwin: ['/Users/u/Gr\u00f6\u00dfe', [['/Users/u/gro\u0308\u00dfe', true], ['/Users/u', false]]],
    linux: ['/home/u/n', [['/home/u/n/..x', true], ['/home/u/N', false], ['/home/u/n/../m', false]]],
  };
  for (const [platform, [listed, checks]] of Object.entries(cases)) {
    const from = { platform, env: {}, home: path.join(home, platform) };
    assert.equal(await isKnown(listed, from), null, 'not installed');
    for (const file of configFiles(from)) {
      list(file, listed);
      for (const [root, known] of checks) assert.equal(await isKnown(root, from), known, `${platform} ${root}`);
      for (const bad of ['{', '[]', '{"vaults":{"a":null}}', '{"vaults":{"a":{"path":1}}}', '{}']) {
        fs.writeFileSync(file, bad);
        assert.equal(await isKnown(listed, from), null, bad);
      }
      list(file);
      assert.equal(await isKnown(listed, from), false, 'no vault yet');
      fs.rmSync(file);
    }
  }
  assert.deepEqual(configFiles({ platform: 'linux', env: { XDG_CONFIG_HOME: '/x' }, home: '/h' })[0], path.join('/x', 'obsidian', 'obsidian.json'));

  const files = [path.join(base, 'config', 'obsidian', 'obsidian.json'), path.join(base, 'Library', 'Application Support', 'obsidian', 'obsidian.json')];
  assert.deepEqual((await api('obsidian')).json, { known: null });
  for (const file of files) list(file, path.join(base, 'vault2'));
  assert.deepEqual((await api('obsidian')).json, { known: false });
  for (const file of files) list(file, root);
  assert.deepEqual((await api('obsidian')).json, { known: true });
});

test('an SVG cannot run script when it is opened by its address', async () => {
  const res = await api('file', { path: 'p.svg' });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-security-policy'], /default-src 'none'.*sandbox$/);
});

test('a sound, a video and a PDF are served, also in parts', async () => {
  const pdf = await api('file', { path: 'd.pdf' });
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.match(pdf.headers['content-security-policy'], /default-src 'none'.*frame-ancestors http:\/\/localhost:\* http:\/\/127\.0\.0\.1:\*$/);
  assert.equal((await api('file', { path: 's.mp3' })).body, '0123456789');
  const cases = { 'bytes=2-4': [206, '234', '2-4/10'], 'bytes=7-': [206, '789', '7-9/10'], 'bytes=-2': [206, '89', '8-9/10'], 'bytes=5-99': [206, '56789', '5-9/10'], 'bytes=10-': [416, '', '*/10'], 'bytes=a': [200, '0123456789', undefined] };
  for (const [range, [status, body, part]] of Object.entries(cases)) {
    const res = await api('file', { path: 's.mp3' }, { headers: { Range: range } });
    assert.deepEqual([res.status, res.body, res.headers['content-range']], [status, body, part && `bytes ${part}`], range);
  }
});

test('a change of a file is told to the page, and served', async () => {
  const told = [];
  const req = http.get({ host: '127.0.0.1', port, path: `/api/events?${new URLSearchParams({ root })}`, headers: { Host: `localhost:${port}` } });
  const res = await new Promise((r) => req.on('response', r));
  res.setEncoding('utf8').on('data', (c) => told.push(c));
  const until = async (name) => {
    for (let i = 0; i < 100 && !told.join('').includes(name); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(told.join('').includes(name), name);
  };
  write('sub/Other # 🎉.md', 'changed');
  await until('Other # 🎉');
  assert.equal((await api('note', { path: 'sub/Other # 🎉.md' })).json.text, 'changed');
  write('fresh/New.md', '[[index]]');
  await until('fresh/New.md');
  assert.deepEqual((await api('backlinks', { path: 'index.md' })).json.results.map((l) => l.path), ['fresh/New.md']);
  told.length = 0;
  fs.rmSync(path.join(root, 'fresh'), { recursive: true });
  await until('fresh/New.md');
  assert.equal((await api('note', { path: 'fresh/New.md' })).status, 404);
  req.destroy();
});

test('the commands: new makes a vault, check reports with a line and fails only on a broken link', () => {
  const made = path.join(base, 'made');
  assert.equal(run('new', made).status, 0);
  assert.ok(fs.existsSync(path.join(made, '.obsidian/app.json')));
  assert.equal(run('new', made).status, 2);
  const clean = run('check', made);
  assert.equal(clean.status, 0);
  assert.match(clean.stdout, /without a description:\n {2}index\.md:1/);
  fs.appendFileSync(path.join(made, 'index.md'), 'x\n[[gone]]\n');
  const broken = run('check', made);
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /index\.md:7 {2}\[\[gone\]\]/);
  assert.equal(run('check').status, 2);
  assert.equal(run('check', path.join(base, 'none')).status, 2);
});

test('the start files of a wiki do not replace those of a new vault, and have no broken links', () => {
  const wiki = path.join(base, 'wiki');
  run('new', wiki);
  const templates = path.join(here, 'plugin/plugins/hubsidian/skills/llm-wiki/templates');
  assert.deepEqual(fs.readdirSync(templates).filter((name) => fs.existsSync(path.join(wiki, name))), []);
  fs.cpSync(templates, wiki, { recursive: true });
  fs.writeFileSync(path.join(wiki, 'CLAUDE.md'), 'This folder is an LLM wiki.\n');
  const { status, stdout } = run('check', wiki);
  assert.equal(status, 0);
  assert.doesNotMatch(stdout, /CLAUDE/);
});

test('only a local page can frame Hubsidian, and a picture in a note cannot hold an event stream', async () => {
  assert.match((await call('/')).headers['content-security-policy'], /; frame-ancestors http:\/\/localhost:\* http:\/\/127\.0\.0\.1:\*$/);
  assert.equal((await api('events', {}, { headers: { 'Sec-Fetch-Dest': 'image' } })).status, 403);
  assert.equal((await api('file', { path: 'p.svg' }, { headers: { 'Sec-Fetch-Dest': 'image' } })).status, 200);
});

test('a search or a table that takes too long is stopped', async (t) => {
  t.after(() => ['slow.md', 'map.md'].forEach((name) => fs.rmSync(path.join(root, name))));
  write('slow.md', 'a '.repeat(3_000_000));
  write('map.md', `---\nl: [${Array(1500).fill('{a: 1}').join(',')}]\nb: {a: "${'z'.repeat(9_000_000)}"}\n---\n`);
  for (let i = 0; i < 50 && (await api('note', { path: 'map.md' })).status !== 200; i++) await new Promise((r) => setTimeout(r, 100));
  for (const [route, params] of [['search', { q: `"${'a '.repeat(245)}b"`, block: 1 }], ['base', { text: 'filters: l.contains(b)', from: 'map.md' }]]) {
    const { status, json } = await api(route, params);
    assert.deepEqual([route, status, json.code], [route, 503, 'slow']);
  }
  assert.equal((await api('search', { q: 'nice' })).status, 200);
});
