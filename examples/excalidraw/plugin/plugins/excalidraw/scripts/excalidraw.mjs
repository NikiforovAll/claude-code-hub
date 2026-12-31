#!/usr/bin/env node
// Commands for the drawings of the Excalidraw add-on. Run without arguments for the help.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { outline } from '../lib/outline.mjs';
import { EXT, isDrawing, parseDrawing } from '../lib/scene.mjs';

const HELP = `Usage: node excalidraw.mjs <command> [<file.excalidraw>]

  list                                The drawings on the list of this session. * is the open one
  outline <file>                      One line for each shape: id, type, text, position, size, and the ends of an arrow
  view <file> [--ids a,b]             Make a picture and print its path. --ids shows only these shapes
  draw <file> --mermaid <file or ->   Add a diagram from Mermaid text. - reads it from stdin
  draw <file> --shapes <file or ->    Add shapes from a JSON list, for example:
      [{"id": "api", "label": "API", "x": 0, "y": 0}, {"id": "db", "type": "ellipse", "label": "Orders"},
       {"type": "arrow", "from": "api", "to": "db", "label": "reads"}]
      Types: rectangle (default), ellipse, diamond, text (with "text"), arrow (with "from" and "to").
      Also: width, height, fontSize, backgroundColor, strokeColor, strokeStyle, link. Without x and y, boxes go on a grid.
      from and to can also name a box that is in the drawing.
      --replace                       Empty the drawing first

  add <file>                          Put a drawing on the list. It opens when no other one is open
  open <file>                         Put a drawing on the list and open it, in place of the one that is open

A new diagram goes to the right of what is there. draw also puts the drawing on the list, as add does. A drawing
outside the project and the folder for new drawings works after the user opened it. draw and --ids need the
Excalidraw tab of this session to be open.
--url <address>                       The add-on's address, when the board does not know it
`;
// The tab cannot make the picture, but Scratchpad can.
const NO_TAB = new Set(['no-page', 'no-server', 'slow-page', 'elsewhere', 'board']);
const OPEN_TAB = 'Open the Excalidraw tab of this session, or ask the user to open it.';
const isWindows = process.platform === 'win32';
const stop = (text) => {
  throw new Error(text);
};

// Both commands are .cmd files on Windows, which need a shell. The arguments come in as variables, so the shell cannot read them as code.
function run(command, args) {
  const env = { ...process.env };
  let line = command;
  for (const [n, arg] of args.entries()) {
    env[`EXCALIDRAW_ARG_${n}`] = arg;
    line += isWindows ? ` "%EXCALIDRAW_ARG_${n}%"` : ` "$EXCALIDRAW_ARG_${n}"`;
  }
  return new Promise((resolve) => {
    const child = spawn(line, { shell: true, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code === 0 ? out : null));
  });
}

// {origin, place}. The board leaves {project} and {sessionId} in its list, because they are the same for the whole list.
function addonAt(address, project = '') {
  const url = new URL(address);
  const known = { '{project}': project, '{sessionId}': process.env.CLAUDE_CODE_SESSION_ID ?? '' };
  const place = Object.fromEntries(['session', 'project', 'folder'].map((key) => [key, url.searchParams.get(key) ?? '']).map(([key, value]) => [key, known[value] ?? value]));
  return { origin: url.origin, place };
}

// {origin, place} of the session's add-on, or null.
async function findAddon(given) {
  if (given) return addonAt(given);
  const text = await run('claude-code-kanban', ['addon', 'list', '--json']);
  const list = JSON.parse(text ?? '{}');
  const own = [list.session, list.project, list.global].flatMap((addons) => addons ?? []).find((addon) => addon.key === 'excalidraw');
  return own ? addonAt(own.url, list.projectPath) : null;
}

async function ask(addon, method, route, { params, body } = {}) {
  if (!addon) stop(`This session has no Excalidraw add-on. ${OPEN_TAB}`);
  let res;
  try {
    res = await fetch(`${addon.origin}/api/${route}?${new URLSearchParams({ ...addon.place, ...params })}`, { method, body: body && JSON.stringify(body) });
  } catch {
    return { status: 503, code: 'no-server' };
  }
  return { status: res.status, isOk: res.ok, ...(await res.json().catch(() => ({}))) };
}
const askJob = (addon, body) => ask(addon, 'POST', 'job', { body });

const WHY = {
  'no-server': OPEN_TAB,
  'no-page': OPEN_TAB,
  'slow-page': 'The Excalidraw tab did not answer in 10 seconds. Reload it.',
  large: 'This is larger than 20 MB.',
  path: 'This is not a path to a drawing.',
  elsewhere: 'This drawing is outside the project and the folder for new drawings. Ask the user to open it with Open in the Excalidraw tab.',
  file: 'There is no such file.',
  board: 'The board did not answer, or it has an older version of this add-on.',
};
const failed = (answer) => stop(answer.message ?? WHY[answer.code] ?? `The add-on answered ${answer.status} ${answer.code ?? ''}`);

function fullPath(asked) {
  if (!asked) stop('Give the path of a drawing');
  if (!isDrawing(asked)) stop(`The name of a drawing ends with ${EXT}`);
  return path.resolve(asked);
}

const readInput = (from) => fs.readFileSync(from === '-' ? 0 : from, 'utf8');
const readDrawing = (file) => parseDrawing(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : stop(`There is no file ${file}`));

async function put(route, file, url) {
  const answer = await ask(await findAddon(url), 'POST', route, { params: { path: file } });
  if (!answer.isOk) failed(answer);
  console.log(answer.isOpen ? 'It is open in the tab.' : `It is on the list. The tab stays on the drawing that is open: ${answer.open}`);
}

const commands = {
  async list(_file, { url }) {
    const answer = await ask(await findAddon(url), 'GET', 'collection');
    if (!answer.isOk) failed(answer);
    const lines = answer.drawings.map((d) => `${d.path === answer.open ? '*' : ' '} ${d.path}${d.isMissing ? ' (the file is not there)' : ''}`);
    console.log(`${lines.join('\n') || 'No drawings'}\nNew drawings go in ${answer.folder ?? 'no folder: the session has no project'}`);
  },
  add: (file, { url }) => put('add', file, url),
  open: (file, { url }) => put('open', file, url),
  outline(file) {
    const lines = outline(readDrawing(file));
    console.log(lines.length ? lines.join('\n') : 'The drawing is empty');
  },
  async view(file, { ids, url }) {
    readDrawing(file);
    const wanted = ids?.split(',').map((id) => id.trim()).filter(Boolean);
    const addon = await findAddon(url);
    const answer = addon ? await askJob(addon, { kind: 'view', path: file, ids: wanted }) : { code: 'no-page' };
    if (answer.png) {
      console.log(`${answer.png}\nMade by the Excalidraw tab.`);
      if (answer.missing?.length) console.log(`Not in the drawing: ${answer.missing.join(', ')}`);
      return;
    }
    if (wanted || !NO_TAB.has(answer.code)) failed(answer);
    const picture = (await run('scratch', ['preview', file]))?.trim().split(/\r?\n/).at(-1);
    if (!picture || !fs.existsSync(picture)) stop(`No picture. ${OPEN_TAB} Or install Scratchpad, which makes pictures without the tab.`);
    console.log(`${picture}\nMade by Scratchpad, because the tab could not make it. The font is not the one in the tab, so texts can be wider or narrower there.`);
  },
  async draw(file, { mermaid, shapes, replace, url }) {
    if ((mermaid === undefined) === (shapes === undefined)) stop('Give --mermaid or --shapes');
    const what = {};
    if (mermaid !== undefined) what.mermaid = readInput(mermaid);
    else {
      try {
        what.shapes = JSON.parse(readInput(shapes));
      } catch (e) {
        stop(`The shapes are not a JSON list: ${e.message}`);
      }
    }
    const answer = await askJob(await findAddon(url), { kind: 'draw', path: file, replace, ...what });
    if (!answer.hash) failed(answer);
    console.log(outline({ elements: answer.elements }).join('\n'));
    console.log(`\n${answer.isNew ? 'Made' : 'Added to'} ${answer.path}`);
    if (answer.isOpen) console.log('It is open in the tab.');
    else console.log(answer.isListed ? 'It is on the list. The tab stays on the drawing that is open.' : 'The board did not answer, so it is not on the list. Run add later.');
  },
};

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { ids: { type: 'string' }, mermaid: { type: 'string' }, shapes: { type: 'string' }, replace: { type: 'boolean' }, url: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const [command, file] = positionals;
  if (values.help || !command) return console.log(HELP);
  if (!Object.hasOwn(commands, command)) stop(`Unknown command ${command}\n\n${HELP}`);
  await commands[command](command === 'list' ? null : fullPath(file), values);
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
