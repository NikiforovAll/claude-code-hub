import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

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
  server = spawn(process.execPath, ['server.mjs'], { cwd: here, env: { ...process.env, PORT: port }, stdio: 'inherit' });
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

test('notes, the list, backlinks and search', async () => {
  const note = await api('note', { path: 'sub/Other # 🎉.md' });
  assert.equal(note.json.text, 'hello');
  assert.deepEqual((await api('backlinks', { path: 'sub/Other # 🎉.md' })).json.map((l) => [l.path, l.line]), [['index.md', 4]]);
  assert.deepEqual((await api('list')).json.map((g) => g.name), ['', 'sub']);
  assert.equal((await api('search', { q: 'HELLO' })).json.results[0].path, 'sub/Other # 🎉.md');
  assert.equal((await api('note', { path: 'bin.md' })).json.error, 'The file is not text');
});

test('no file outside the vault is served, also not through a link', async () => {
  const files = (await api('files')).json;
  assert.ok(!files.some((f) => f.startsWith('out/')));
  for (const out of ['../secret.md', 'out/secret.md', path.join(base, 'secret.md'), 'sub/../../secret.md', '.obsidian/app.json']) assert.equal((await api('note', { path: out })).status, 404, out);
  for (const out of ['../secret.png', '..\\secret.png', 'out/secret.png', path.join(base, 'secret.png'), 'a\0.png']) assert.equal((await api('file', { path: out })).status, 404, out);
  assert.equal((await api('file', { path: 'index.md' })).status, 415);
});

test('an SVG cannot run script when it is opened by its address', async () => {
  const res = await api('file', { path: 'p.svg' });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-security-policy'], /default-src 'none'.*sandbox$/);
});

test('a sound, a video and a PDF are served, also in parts', async () => {
  const pdf = await api('file', { path: 'd.pdf' });
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.match(pdf.headers['content-security-policy'], /default-src 'none'.*frame-ancestors 'self'$/);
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
  assert.deepEqual((await api('backlinks', { path: 'index.md' })).json.map((l) => l.path), ['fresh/New.md']);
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
