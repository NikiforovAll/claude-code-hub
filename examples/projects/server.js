'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT ?? 3548);
const MAX_NOTES = 200_000;
const ALLOWED = new Set(
  ['localhost', '127.0.0.1', '[::1]', HOST, ...(process.env.ALLOWED_HOSTS || '').split(',')]
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
);

const store = import('./plugin/plugins/hub-projects/scripts/store.mjs');

async function withNotes(p) {
  const file = (await store).notesOf(p);
  try {
    const [text, stat] = await Promise.all([fs.promises.readFile(file, 'utf8'), fs.promises.stat(file)]);
    return { ...p, notes: text.slice(0, MAX_NOTES), notesAt: stat.mtimeMs };
  } catch {
    return p;
  }
}

const app = express();

app.use((req, res, next) => {
  const host = (req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  if (ALLOWED.has(host)) return next();
  res.status(403).json({ error: `host ${host || '(none)'} is not allowed` });
});

if (process.env.HUB_SDK_SERVER) require(process.env.HUB_SDK_SERVER).mount(app);

app.get('/api/projects', async (_req, res) => {
  const { readProjects, STORE } = await store;
  try {
    res.json({ projects: await Promise.all(readProjects().map(withNotes)) });
  } catch (e) {
    res.status(500).json({ error: `${STORE}: ${e.message}` });
  }
});

app.use(express.static(path.join(__dirname, 'public')));

const server = app.listen(PORT, HOST, () => {
  console.log(`Projects running at http://localhost:${server.address().port}`);
});
server.keepAliveTimeout = 65_000;
server.on('error', (err) => {
  console.error(`Projects could not listen on ${HOST}:${PORT}: ${err.message}`);
  process.exit(1);
});
