'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readJson } = require('./plugin-status');

const END_MS = 3000;

// Where the terminal provider lists the terminals that run outside of its own processes, so they go on
// when the hub stops it. The provider takes each one out when it ends, and removes the file when it holds none.
function keptFile(hubDir, configDir) {
  const name = crypto.createHash('sha256').update(configDir).digest('hex').slice(0, 16);
  return path.join(hubDir, 'kept-terminals', `${name}.json`);
}

// The provider puts this file beside it while blocks run there too: programs that a tab opens again by itself. They
// end in a stop of the hub, but they hold no work, so they stop neither a restart nor the eviction of a dir.
const hasWorkToEnd = (file) => fs.existsSync(file) || fs.existsSync(`${file}.blocks`);

function readKept(file) {
  return Object.entries(readJson(file)?.terminals ?? {}).map(([id, t]) => ({ id: t?.id ?? id, cwd: t?.cwd }));
}

// Asks the provider to end them, and answers with the ones that may still run. Never throws, and never
// takes longer than ms.
async function endKept({ file, url, token, ms = END_MS }) {
  if (!hasWorkToEnd(file)) return [];
  if (url) await fetch(url, { method: 'POST', headers: { 'x-terminal-token': token }, signal: AbortSignal.timeout(ms) }).catch(() => {});
  return readKept(file);
}

module.exports = { keptFile, hasWorkToEnd, readKept, endKept };
