# Projects

One session leads a long-running project: it plans with the user, keeps what the project knows in a scratchpad, and gives the work to other sessions. The user guide is [Lead a project from one session](https://nikiforovall.blog/claude-code-hub/guides/project-leads/). This file says how the system works.

## Methodology

The system rests on a few principles. The skills apply them, and the rest is left to the lead and the user.

1. **One session keeps the whole picture.** The lead plans, decides with the user and checks results. It hands out the real work, so its context stays free for the project.
2. **Knowledge lives in files, not in the conversation.** A conversation gets cleared, compacted or lost. The scratchpad must be enough for a new session to go on.
3. **The layout follows the project.** Only the index is fixed. A daily meeting routine and a migration need different files. The lead tidies them as work finishes, and proposes a new layout when the scope changes or the index no longer leads to an answer.
4. **One writer.** Only the lead writes in the scratchpad. Workers report to it, so the knowledge stays consistent.
5. **Continue recent work, start the rest new.** A worker that ran within the last hour gets the follow-up on its work. A late resume pays again for the whole old conversation, so other work goes to a new worker, with a task that it can do without the earlier conversation.
6. **The board shows the scope.** The lead keeps a task for each agreed piece of work, with its worker and what it waits for, so the user sees the state without asking.
7. **The user decides who leads.** A session becomes a lead only when the user promotes it, and the user can undo it. No other session gets extra instructions.
8. **Keep the structure loose.** A project is a lead and a scratchpad. Groups, folders and the number of workers are choices, not rules.

## Parts

| Part | Where | What it does |
| --- | --- | --- |
| Skill `promote-to-project` | `plugin/plugins/hub-projects/skills/` | Promotes the session, or ends the role with `--demote` |
| Skill `lead-project` | `plugin/plugins/hub-projects/skills/` | The instructions of a lead. Works without the hook too |
| Script | `plugin/plugins/hub-projects/scripts/projects.mjs` | `promote`, `board`, `demote`, `list` |
| Hook | `plugin/plugins/hub-projects/scripts/hook.mjs` | Tells a lead its role after `/compact` and a resume |
| Mod | `mod.json`, `kanban.css`, `kanban.js` | Draws the crown in Kanban's session list. A click opens the scratchpad as a pane |

The extension is a mod that brings a Claude Code plugin, so it has no server and no tab. The plugin depends on `scratchpad@scratchpad`. Claude Code does not load it without that plugin.

## Data

- `<config dir>/hub-projects/projects.json`: per project the name, the lead's session id and the scratchpad's path. `earlier` holds the leads that `board` still has to clear away.
- The name of a project is the title of the session, unless the user gives one. The first title stays, also when the session gets a new one.
- `<folder>/_scratchpads/<project>/knowledge/`: the scratchpad. `scratchpad.json` is its manifest and `project.md` is the index. The lead chooses the rest.
- `<folder>/_scratchpads/<project>/`: next to `knowledge/`, the working files: specs, drafts, worker reports. They can be deleted, and the project loses no knowledge. The exception is `archive/`: text the lead was not sure about, deleted only when the user agrees. Nothing deletes these files on its own.

## From promote to demote

```mermaid
sequenceDiagram
  participant U as User
  participant L as Lead session
  participant S as projects.json
  participant K as Kanban
  U->>L: promote-to-project [name]
  L->>S: promote: record the lead, make the scratchpad
  L->>K: board: pin, link project.md and scratchpad.json
  Note over K: both links on one session = crown
  U->>L: /compact or resume
  L->>S: SessionStart hook: is this session a lead?
  Note over L: the hook adds one line that names the lead-project skill
  U->>L: promote-to-project --demote
  L->>S: demote: no lead
  L->>K: remove links and pin
```

## How the parts keep to it

- **Nothing for other sessions.** The hook prints only for a session that `projects.json` names as a lead. It does not run on a normal start.
- **A new session is not the lead.** `/clear` starts a new session, so the role, the crown and the workers stay with the old one. The user resumes that one, or promotes the new one with the name of the project and lets it take over the scratchpad and the workers.
- **The hook adds a pointer, not the instructions.** The skill holds them, so they have one source.
- **A project is not a group.** `board` puts a new lead in a group only when it takes the place of a lead that was in one.
- **The marker is data.** The mod reads the linked documents of each session. It writes only on a click on the crown, which adds the scratchpad pane to that session. Any session that links both files of one scratchpad gets the crown.

## Limits

- The pane shows the scratchpad only when the Scratchpads extension is on. Without it, the pane has a button that opens the scratchpad in its own window, which needs only the scratch CLI.
- Kanban can change the parent of a session only inside a group. When a session that is in no group takes over, the workers still show under the earlier lead.

## Cost

- The hook runs only on a resume and `/compact`, about 65 ms each time.
- The mod asks Kanban for the linked documents at most every 15 seconds, and only when the session list is drawn again.

## Develop

```bash
node --test examples/projects/test/projects.test.js
claude-code-hub ext install ./examples/projects
```

Run the commands from the root of the repository. Add the scratchpad marketplace first: `claude plugin marketplace add NikiforovAll/scratchpad`.

The script runs `claude-code-kanban` from `PATH`, else through `npx`. `CCK_CLI` and `SCRATCH_CLI` name a script to run in place of the commands on `PATH`. The tests use them.
