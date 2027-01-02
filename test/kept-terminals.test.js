const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { keptFile, hasWorkToEnd, endKept } = require('../lib/kept-terminals');

describe('kept terminals', () => {
  let dir;
  let file;
  let server;
  let answer;
  let calls;
  let url;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-kept-'));
    file = keptFile(dir, 'C:\\a');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ terminals: { t1: { cwd: 'C:\\p' } } }));
    calls = [];
    server = http.createServer((req, res) => {
      calls.push({ method: req.method, token: req.headers['x-terminal-token'] });
      answer(res);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${server.address().port}/end`;
  });
  afterEach(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true });
  });

  it('has a file for each hub dir and config dir', () => {
    assert.equal(new Set([file, keptFile(dir, 'C:\\b'), keptFile(`${dir}2`, 'C:\\a')]).size, 3);
  });

  it('asks nothing when there is no file', async () => {
    fs.rmSync(file);
    assert.deepEqual(await endKept({ file, url, token: 'T' }), []);
    assert.equal(calls.length, 0);
  });

  it('asks also when only blocks are left, which count as no terminal', async () => {
    fs.rmSync(file);
    fs.writeFileSync(`${file}.blocks`, 'x');
    assert.equal(hasWorkToEnd(file), true);
    answer = (res) => res.writeHead(204).end();
    assert.deepEqual(await endKept({ file, url, token: 'T' }), []);
    assert.equal(calls.length, 1);
  });

  it('asks with the token and names what the provider leaves in the file', async () => {
    answer = (res) => {
      fs.writeFileSync(file, JSON.stringify({ terminals: { t2: { id: 's2', cwd: 'D:\\q' } } }));
      res.writeHead(204).end();
    };
    assert.deepEqual(await endKept({ file, url, token: 'T' }), [{ id: 's2', cwd: 'D:\\q' }]);
    assert.deepEqual(calls, [{ method: 'POST', token: 'T' }]);
  });

  it('names every kept terminal when the provider is down, fails or hangs', async () => {
    const all = [{ id: 't1', cwd: 'C:\\p' }];
    assert.deepEqual(await endKept({ file, url: undefined, token: 'T' }), all);
    answer = (res) => res.writeHead(500).end();
    assert.deepEqual(await endKept({ file, url, token: 'T' }), all);
    answer = () => {};
    const t0 = Date.now();
    assert.deepEqual(await endKept({ file, url, token: 'T', ms: 100 }), all);
    assert.ok(Date.now() - t0 < 1000);
  });
});
