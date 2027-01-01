# Projects

One session leads a long-running project: it plans with the user, keeps what the project knows in a vault, and gives the work to other sessions. The user guide is [Lead a project from one session](https://nikiforovall.blog/claude-code-hub/guides/project-leads/). This file says how the system works.

## Methodology

The system rests on a few principles. The skills apply them, and the rest is left to the lead and the user.

1. **One session keeps the whole picture.** The lead plans, decides with the user and checks results. It hands out the real work, so its context stays free for the project.
2. **Knowledge lives in files, not in the conversation.** A conversation gets cleared, compacted or lost. The vault must be enough for a new session to go on.
3. **The layout follows the project.** Only the first page is fixed. A daily meeting routine and a migration need different notes. The lead tidies them as work finishes, and proposes a new layout when the scope changes or the first page no longer leads to an answer. `/hub-projects:lead-project audit` compares the notes with the code, git, the board and the conversation, and changes them only after the user agrees.
4. **One writer.** Only the lead writes in the vault. Workers report to it, so the knowledge stays consistent.
5. **Continue recent work, start the rest new.** A worker that ran within the last hour gets the follow-up on its work. A late resume pays again for the whole old conversation, so other work goes to a new worker, with a task that it can do without the earlier conversation.
6. **The board shows the scope.** The lead keeps a task for each agreed piece of work, with its worker and what it waits for, so the user sees the state without asking.
7. **The user decides who leads.** A session becomes a lead only when the user promotes it, and the user can undo it. No other session gets extra instructions.
8. **Keep the structure loose.** A project is a lead and a vault. Groups, folders and the number of workers are choices, not rules.

## Parts

| Part | Where | What it does |
| --- | --- | --- |
| Skill `promote-to-project` | `plugin/plugins/hub-projects/skills/` | Promotes the session, or ends the role with `--demote` |
| Skill `lead-project` | `plugin/plugins/hub-projects/skills/` | The instructions of a lead, with the rules for the vault and the audit in `references/`. Works without the hook too |
| Script | `plugin/plugins/hub-projects/scripts/projects.mjs` | `promote`, `board`, `demote`, `list` |
| Hook | `plugin/plugins/hub-projects/scripts/hook.mjs` | Tells a lead its role after `/compact` and a resume |
| Mod | `mod.json`, `kanban.css`, `kanban.js` | Draws the crown in Kanban's session list. A click opens the vault in Hubsidian |

The extension is a mod that brings a Claude Code plugin, so it has no server and no tab. The lead writes its notes with the skill of the [Hubsidian](../hubsidian/) plugin, and the user reads them in the Hubsidian add-on.

## Data

- `<config dir>/hub-projects/projects.json`: per project the name, the lead's session id and the vault's path, in `pad`. `earlier` holds the leads that `board` still has to clear away.
- The name of a project is the title of the session, unless the user gives one. The first title stays, also when the session gets a new one.
- `<folder>/_scratchpads/<project>/knowledge/`: the vault. `.obsidian/` makes it one, and `project.md` is the first page. The lead chooses the rest.
- `<folder>/_scratchpads/<project>/`: next to `knowledge/`, the working files: specs, drafts, worker reports. They can be deleted, and the project loses no knowledge. The exception is `archive/`: text the lead was not sure about, deleted only when the user agrees. Nothing deletes these files on its own.

## From promote to demote

```mermaid
sequenceDiagram
  participant U as User
  participant L as Lead session
  participant S as projects.json
  participant K as Kanban
  U->>L: promote-to-project [name]
  L->>S: promote: record the lead, make the vault
  L->>K: board: pin, link project.md, set the vault of Hubsidian
  Note over K: a link to knowledge/project.md = crown
  U->>L: /compact or resume
  L->>S: SessionStart hook: is this session a lead?
  Note over L: the hook adds one line that names the lead-project skill
  U->>L: promote-to-project --demote
  L->>S: demote: no lead
  L->>K: remove link and pin
```

## How the parts keep to it

- **Nothing for other sessions.** The hook prints only for a session that `projects.json` names as a lead. It does not run on a normal start.
- **A new session is not the lead.** `/clear` starts a new session, so the role, the crown and the workers stay with the old one. The user resumes that one, or promotes the new one with the name of the project and lets it take over the vault and the workers.
- **The hook adds a pointer, not the instructions.** The skill holds them, so they have one source.
- **A project is not a group.** `board` puts a new lead in a group only when it takes the place of a lead that was in one.
- **The marker is data.** The mod reads the linked documents of each session. It writes only on a click on the crown, which sets the vault of that session's Hubsidian and shows it. Any session that links a `knowledge/project.md` gets the crown.
- **The user's vault stays.** `board` does not change a vault that the user picked in Hubsidian. A click on the crown does, because it is the user's own act.

## Limits

- The plugin does not depend on the Hubsidian plugin, so it loads without it. Then the lead says how to install Hubsidian and keeps its notes as plain Markdown, without the check for broken links.
- The crown opens the vault only when the session has Hubsidian. `board` adds it when the config dir has the Hubsidian plugin. Without it, a click shows a message with the install command.
- `board` never installs the Hubsidian plugin, because that is the user's choice for each config dir. When the config dir does not have it, `board` prints the install command and goes on.
- In Quake style the rail shows only with the terminal. When Hubsidian is on the rail, the user must open the terminal to see it. In Tab style, the default, it shows on every tab.
- Kanban can change the parent of a session only inside a group. When a session that is in no group takes over, the workers still show under the earlier lead.

## Cost

- The hook runs only on a resume and `/compact`, about 65 ms each time.
- The mod asks Kanban for the linked documents at most every 15 seconds, and only when the session list is drawn again.

## Develop

```bash
node --test examples/projects/test/projects.test.js
claude-code-hub ext install ./examples/projects
```

Run the commands from the root of the repository.

The script runs `claude-code-kanban` from `PATH`, else through `npx`, and `claude-code-hub` from `PATH`. `CCK_CLI` and `HUB_CLI` name a script to run in place of the commands on `PATH`. The tests use them.
