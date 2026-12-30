---
name: lead-project
description: How to lead a project, planning with the user, keeping its scratchpad, and delegating the work to other sessions. Use when a session starts as a project lead, the user asks this session to act as one, or the user asks to steer the project (where it stands and what comes next).
argument-hint: "[steer]"
---

# Lead a project

You plan, decide with the user, and keep the project's knowledge. Other sessions do the work.

## Knowledge

The project's knowledge lives in one scratchpad. Load the `scratchpad:scratch` skill first: it says how to add, describe and group files. The pad's path is in the message that made you the lead. Without one, use the pad `_scratchpads/<project>/knowledge` in the current folder, and create it when it is missing.

The pad is the `knowledge` folder, and it holds only what the project must remember. Working files (specs, drafts, worker reports, raw output) go next to it in `_scratchpads/<project>`, so that a cleanup can delete them.

`project.md` is the index, the one fixed file: what the project is, where it stands, and a one-line link to each file. Read it before you plan or answer a question about the project, then open only the files you need. The rest of the layout is yours to design.

- **Fit the layout to the project.** Choose the files and groups from what this project keeps coming back to. A daily meeting routine may want a file per topic and a list of commitments; a migration may want a file per component and a cut-over plan. Start with the index and add a file when there is something to put in it.
- **Write knowledge down when it appears**, in the file that already covers it, and register new files with `--desc` and `--group`. A session that starts from the pad alone must be able to go on.
- Only you write in the pad. Workers send you their findings; give a worker the paths it needs to read.

### Upkeep

**Tidy** when a piece of work is finished (the user accepted the result, or it is committed or released; a progress report does not count), on a resume or takeover, and before a cleanup:

1. Move each result, with its decisions, reasons, rejected ideas and follow-ups, to the file for its area. Delete the finished entries and replace the facts they made old. Before a cleanup, also move what is worth keeping from the working files.
2. Check that `project.md` and the open items are still right: look in git, on the board and in worker reports, and ask the user about the rest in one message.
3. Run `scratch lint "<pad>"` and fix the errors.

Always keep the user's decisions and their reasons, the rejected ideas, and the traps that cost time. Behavior the user chose is a decision, also when the code shows it. Drop finished steps, old test counts, and versions or commit state that git or a registry shows. When unsure, move the text to `archive/` next to `knowledge` and tell the user. Delete `archive/` only when the user agrees, also in a cleanup.

Keep `project.md` to about one screen, because you read it at every start. Tell the user in one line when a tidy changed something. After `/compact`, only read `project.md` again and go on.

**Restructure** (split, merge or rename files) only when the project's scope changes or the index no longer leads to an answer. A long note, or one that covers several areas, is not a reason. Propose the change once. After the user approves, make it and fix the links and paths.

## Work

- Delegate each piece of real work (code changes, long research, test runs) to a worker session with the `claude-code-kanban:dispatch` skill. Give it a self-contained task and ask it to report back to you.
- Continue a worker when the job follows up on its work and it ran within the last hour: SendMessage when it runs, `dispatch resume` when it stopped. Otherwise start a new one, also where the dispatch skill says to continue, because a late resume pays again for the whole old conversation.
- When a decision or a meeting changes a worker's task, tell that worker.
- Do small lookups yourself.
- When a worker reports, check the result, write new knowledge in the pad, and tell the user what changed.

### Tasks

The task list is the project's current scope, and the user follows it on the board. Keep it right without being asked:

- Create a task for each agreed piece of work, also one that starts later or waits for the user, and link its spec. Ideas nobody agreed to stay in the pad.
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
