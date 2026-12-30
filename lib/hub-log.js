'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The tray scripts use the same limit when they start the hub.
const MAX_LOG_BYTES = 5 * 1024 * 1024;

const logFile = (hubDir) => path.join(hubDir, 'hub.log');

function isFile(fd) {
  try {
    return fs.fstatSync(fd).isFile();
  } catch {
    return false;
  }
}

function sameFile(fd, file) {
  try {
    const a = fs.fstatSync(fd, { bigint: true });
    const b = fs.statSync(file, { bigint: true });
    return a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}

// False also when another process locks the file.
function rotate(file, maxBytes) {
  try {
    if (fs.statSync(file).size <= maxBytes) return false;
    fs.renameSync(file, `${file}.1`);
    return true;
  } catch {
    return false;
  }
}

// The stdio of the hub that replaces this one: it cannot write to the terminal that started this hub.
// The tray's cmd redirect locks hub.log on Windows, so there the new hub inherits the handle, and the
// tray applies the limit on its next start.
function restartStdio(hubDir, { stdout = 1, maxBytes = MAX_LOG_BYTES } = {}) {
  const file = logFile(hubDir);
  const inherit = ['ignore', 'inherit', 'inherit'];
  const toFile = isFile(stdout);
  if (toFile && !sameFile(stdout, file)) return inherit;
  if (!rotate(file, maxBytes) && toFile) return inherit;
  try {
    const out = fs.openSync(file, 'a');
    return ['ignore', out, out];
  } catch {
    return 'ignore';
  }
}

// Hubs before 1.29 printed their URL with the token to the log. The mask has the token's length, so the
// file is changed in place while the hub writes to it. Under the tray only this process's own stdout
// can write to the locked file.
function maskToken(file, token, stdout) {
  const at = [];
  const data = fs.readFileSync(file);
  for (let i = data.indexOf(token); i !== -1; i = data.indexOf(token, i + token.length)) at.push(i);
  if (!at.length) return;
  let own;
  try {
    own = fs.openSync(file, 'r+');
  } catch (err) {
    if (!sameFile(stdout, file)) throw err;
  }
  try {
    for (const i of at) fs.writeSync(own ?? stdout, '*'.repeat(token.length), i);
  } finally {
    if (own !== undefined) fs.closeSync(own);
  }
}

function hideLoggedToken(hubDir, token, { stdout = 1 } = {}) {
  for (const file of [logFile(hubDir), `${logFile(hubDir)}.1`]) {
    try {
      maskToken(file, token, stdout);
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn(`The token in ${file} is not hidden: ${err.message}`);
    }
  }
}

module.exports = { restartStdio, hideLoggedToken };
