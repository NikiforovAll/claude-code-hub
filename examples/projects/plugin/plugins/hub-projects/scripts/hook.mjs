import fs from 'node:fs';
import { leadText, readProjects, setLead, updateProject } from './store.mjs';

const e = JSON.parse(fs.readFileSync(0, 'utf8'));
const projects = readProjects();
// /clear gives the same claude process a new session id, so the process id links the two events.
const pid = process.env.CLAUDE_PID;

if (e.hook_event_name === 'SessionEnd') {
  const p = projects.find((x) => x.lead === e.session_id);
  if (p && pid) updateProject(p.id, (x) => (x.clearedBy = pid));
} else {
  const cleared = e.source === 'clear' && pid && projects.find((x) => x.clearedBy === pid);
  const p = cleared ? updateProject(cleared.id, (x) => setLead(x, e.session_id)) : projects.find((x) => x.lead === e.session_id);
  if (p) {
    const stale = p.earlier?.length ? ' The Kanban board still shows an earlier session as the lead, so also run `board` as that skill says.' : '';
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: leadText(p) + stale } }));
  }
}
