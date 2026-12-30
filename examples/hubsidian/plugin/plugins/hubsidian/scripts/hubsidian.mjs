#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { readVault } from '../lib/files.mjs';
import { plural } from '../lib/text.mjs';

const HELP = `Usage:
  hubsidian.mjs new <folder>     Create a vault with an index note
  hubsidian.mjs check <folder>   List broken links, notes that nothing links to, and notes without a description
                                 Exit code 1: a link is broken`;

const stop = (text) => {
  console.error(text);
  process.exit(2);
};

function create(folder) {
  const root = path.resolve(folder);
  if (fs.existsSync(root) && fs.readdirSync(root).length) stop(`The folder is not empty: ${root}`);
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  fs.mkdirSync(path.join(root, '.obsidian'), { recursive: true });
  fs.writeFileSync(path.join(root, '.obsidian', 'app.json'), '{}\n');
  fs.writeFileSync(path.join(root, 'index.md'), `---\ndescription: ""\ncreated: ${today}\nupdated: ${today}\n---\n`);
  console.log(root);
}

const KINDS = {
  broken: 'Broken links',
  unreadable: 'Notes that cannot be read',
  properties: 'Properties with an error',
  orphan: 'Notes that nothing links to',
  description: 'Notes without a description',
};

async function check(folder) {
  const root = path.resolve(folder);
  const index = await readVault(root).catch((e) => stop(`The folder cannot be read: ${e.message}`));
  const faults = index.check();
  for (const [kind, title] of Object.entries(KINDS)) {
    const found = faults.filter((f) => f.kind === kind);
    if (!found.length) continue;
    console.log(`${title}:`);
    for (const { path: file, line, text } of found) console.log(`  ${file}:${line}${text ? `  ${text}` : ''}`);
  }
  const broken = faults.filter((f) => f.kind === 'broken').length;
  console.log(`${plural(index.notes.size, 'note')}, ${plural(broken, 'broken link')}, ${plural(faults.length - broken, 'warning')}`);
  process.exitCode = broken ? 1 : 0;
}

const [command, folder, ...rest] = process.argv.slice(2);
if (['-h', '--help', 'help'].includes(command)) console.log(HELP);
else if (!folder || rest.length || !['new', 'check'].includes(command)) stop(HELP);
else if (command === 'new') create(folder);
else await check(folder);
