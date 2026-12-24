import fs from 'node:fs';
import { leadText, readProjects } from './store.mjs';

const { session_id } = JSON.parse(fs.readFileSync(0, 'utf8'));
const p = readProjects().find((x) => x.lead === session_id);
if (p) {
  const stale = p.earlier?.length ? ' The Kanban board still shows an earlier session as the lead, so also run `board` as that skill says.' : '';
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: leadText(p) + stale } }));
}
