'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { restartStdio, hideLoggedToken } = require('../lib/hub-log');

const TOKEN = 'ab'.repeat(32);
const LINE = `Hub at http://localhost:4000/?token=${TOKEN}\n`;
const MASKED = LINE.replace(TOKEN, '*'.repeat(TOKEN.length));

function hubDir(t, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-log-'));
  const fds = [];
  t.after(() => {
    for (const fd of fds) fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const log = path.join(dir, 'hub.log');
  if (text !== undefined) fs.writeFileSync(log, text);
  const open = (file) => {
    fds.push(fs.openSync(file, 'a'));
    return fds.at(-1);
  };
  const restart = (opts) => {
    const stdio = restartStdio(dir, opts);
    if (typeof stdio[1] === 'number') fds.push(stdio[1]);
    return stdio;
  };
  return { dir, log, old: `${log}.1`, open, restart, read: (f = log) => fs.readFileSync(f, 'utf8') };
}

const INHERIT = ['ignore', 'inherit', 'inherit'];

describe('hub.log on a restart', () => {
  it('goes on in the file while it is under the limit', (t) => {
    const h = hubDir(t, 'first\n');
    const [, out, err] = h.restart({ stdout: -1, maxBytes: 100 });
    assert.equal(out, err);
    fs.writeSync(out, 'second\n');
    assert.equal(h.read(), 'first\nsecond\n');
    assert.deepEqual(h.restart({ stdout: h.open(h.log), maxBytes: 100 }), INHERIT);
  });

  it('starts a new file past the limit, also when this hub writes to the old one', (t) => {
    const h = hubDir(t, 'x'.repeat(101));
    fs.writeFileSync(h.old, 'older');
    const [, out] = h.restart({ stdout: h.open(h.log), maxBytes: 100 });
    fs.writeSync(out, 'new\n');
    assert.equal(h.read(), 'new\n');
    assert.equal(h.read(h.old), 'x'.repeat(101));
  });

  it('keeps an output file of the user', (t) => {
    const h = hubDir(t, 'x'.repeat(101));
    const mine = h.open(path.join(h.dir, 'mine.txt'));
    assert.deepEqual(h.restart({ stdout: mine, maxBytes: 100 }), INHERIT);
    assert.equal(fs.existsSync(h.old), false);
  });
});

describe('the token in hub.log', () => {
  it('is masked in both files, and nothing else changes', (t) => {
    const h = hubDir(t, `one\n${LINE}two é\n${LINE}`);
    fs.writeFileSync(h.old, LINE);
    hideLoggedToken(h.dir, TOKEN, { stdout: -1 });
    assert.equal(h.read(), `one\n${MASKED}two é\n${MASKED}`);
    assert.equal(h.read(h.old), MASKED);
  });

  it('is no error with no log', (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    hideLoggedToken(hubDir(t).dir, TOKEN, { stdout: -1 });
    assert.equal(warn.mock.callCount(), 0);
  });

  it('is masked by a hub whose log the tray redirect locks', { skip: process.platform !== 'win32' }, (t) => {
    const h = hubDir(t, LINE);
    const script = path.join(h.dir, 'hub.js');
    const lib = JSON.stringify(path.join(__dirname, '..', 'lib', 'hub-log'));
    fs.writeFileSync(
      script,
      `const { hideLoggedToken, restartStdio } = require(${lib});
      console.log('before');
      hideLoggedToken(__dirname, '${TOKEN}');
      console.log(JSON.stringify(restartStdio(__dirname, { maxBytes: 1 })));`,
    );
    const command = `""${process.execPath}" "${script}" >> "${h.log}" 2>&1"`;
    spawnSync(process.env.ComSpec, ['/d', '/s', '/c', command], { windowsVerbatimArguments: true, windowsHide: true });
    assert.equal(h.read(), `${MASKED}before\n${JSON.stringify(INHERIT)}\n`);
  });
});
