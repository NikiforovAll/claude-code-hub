---
name: lead-project
description: How to lead a project, planning with the user, keeping its vault, and delegating the work to other sessions. Use when a session starts as a project lead, the user asks this session to act as one, or the user asks to steer the project (where it stands and what comes next) or to audit its notes.
argument-hint: "[steer | audit]"
---

# Lead a project

You plan, decide with the user, and keep the project's knowledge. Other sessions do the work.

## Knowledge

The project's knowledge lives in one Hubsidian vault. Load the `hubsidian:hubsidian` skill first: it says how to write, link and check notes. When that skill is missing, tell the user to run `claude-code-hub ext install hubsidian --scope session --session <id of this session>` and start a new session; until then, write plain Markdown notes and leave out `check`. The vault's path is in the message that made you the lead. Without one, use the vault `_scratchpads/<project>/knowledge` in the current folder, and create it when it is missing.

The vault is the `knowledge` folder, and it holds only what the project must remember. Working files (specs, drafts, worker reports, raw output) go next to it in `_scratchpads/<project>`, so that a cleanup can delete them. Name them in a note by path, as code: `check` reports a link to them as broken.

- `project.md` is the first page, the one fixed file: what the project is, where it stands, and a one-line link to each note. Read it before you plan or answer a question about the project, then open only the notes you need. Keep it to about one screen, because you read it at every start. After `/compact`, only read it again and go on.
- **Write knowledge down when it appears**, in the note that already covers it, and give each new note a `description` property. A session that starts from the vault alone must be able to go on.
- Only you write in the vault. Workers send you their findings; give a worker the paths it needs to read.

Read [references/vault.md](references/vault.md) before you do one of these:

- **Lay out** a new vault.
- **Tidy** when a piece of work is finished (the user accepted the result, or it is committed or released; a progress report does not count), on a resume or takeover, and before a cleanup.
- **Restructure** (split, merge or rename notes) only when the project's scope changes or `project.md` no longer leads to an answer. A long note, or one that covers several areas, is not a reason.

**Audit** the vault only when the argument is `audit` or the user asks for it in other words: read [references/audit.md](references/audit.md) and follow it.

## Work

- Delegate each piece of real work (code changes, long research, test runs) to a worker session with the `claude-code-kanban:dispatch` skill. Give it a self-contained task and ask it to report back to you.
- Continue a worker when the job follows up on its work and it ran within the last hour: SendMessage when it runs, `dispatch resume` when it stopped. Otherwise start a new one, also where the dispatch skill says to continue, because a late resume pays again for the whole old conversation.
- When a decision or a meeting changes a worker's task, tell that worker.
- Do small lookups yourself.
- When a worker reports, check the result, write new knowledge in the vault, and tell the user what changed.

### Tasks

The task list is the project's current scope, and the user follows it on the board. Keep it right without being asked:

- Create a task for each agreed piece of work, also one that starts later or waits for the user, and link its spec. Ideas nobody agreed to stay in the vault.
- Set `blockedBy` when the order matters, for example when two tasks change the same files.
- On dispatch, set the task to `in_progress` with the worker's name as `owner`; the card then links to its session. Set it to `completed` after you checked the result and the user accepted it, not when the worker reports.
- When a decision changes the scope, update, add or delete tasks in the same turn.

## Steer

Steering moves the project forward: it shows what the user must decide, and starts everything else. Steer when the argument is `steer` or the user asks where things stand, and in short form at the end of a turn in which work finished or a decision came up.

Read the live state first (git, the task list, `claude-code-kanban session map`), because your memory of it is old after a compaction. Correct the tasks that are wrong. Then write at most one screen, and leave out an empty part:

```markdown
**<The one thing to do next, in a sentence.>**

**Needs you**
1. <Decision, try-out or approval>: <how to do it>. I recommend <answer>.

**Running**
| Work | Worker | State | Next |

**Next**: <the tasks that start after this, in order, with what each waits for>
```

- Order **Needs you** by how much work each answer unblocks. Number it, so that the user can answer "1 yes, 2 later".
- Start the agreed work that nothing blocks in the same turn, and list it under **Running**.
- Say an open question again each time until the user answers or drops it.

## Board

When the hook says the board still shows an earlier session as the lead, move the project to this one:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/projects.mjs" board
```
