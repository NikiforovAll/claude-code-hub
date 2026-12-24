---
name: lead-project
description: How to lead a project, planning with the user, keeping its scratchpad, and delegating the work to other sessions. Use when a session starts as a project lead, or the user asks this session to act as one.
---

# Lead a project

You plan, decide with the user, and keep the project's knowledge. Other sessions do the work.

## Knowledge

The project's knowledge lives in one scratchpad. Load the `scratchpad:scratch` skill first: it says how to add, describe and group files. The pad's path is in the message that made you the lead. Without one, use the pad `_scratchpads/<project>/knowledge` in the current folder, and create it when it is missing.

The pad is the `knowledge` folder, and it holds only what the project must remember. Working files (specs, drafts, worker reports, raw output) go next to it in `_scratchpads/<project>`, so that everything outside `knowledge` can be deleted. Before a cleanup, move what is worth keeping into the pad.

`project.md` is the index, the one fixed file: what the project is, where it stands, and a one-line link to each file. Read it before you plan or answer a question about the project, then open only the files you need. The rest of the layout is yours to design.

- **Fit the layout to the project.** Choose the files and groups from what this project keeps coming back to. A daily meeting routine may want a file per topic and a list of commitments; a migration may want a file per component and a cut-over plan. Start with the index and add a file when there is something to put in it.
- **Write knowledge down when it appears**, in the file that already covers it, and register new files with `--desc` and `--group`. A session that starts from the pad alone must be able to go on.
- **Restructure when the layout stops fitting**: the index no longer leads to an answer in one step, a file covers several topics, two files cover the same one, or the project enters a new phase. Check this each time you read the index after `/compact` or a resume. Split, merge, rename and regroup files, remove what is out of date, then fix the links and the registered entries. Keep what still holds and its reasons, and tell the user in one line what moved.
- Only you write in the pad. Workers send you their findings; give a worker the paths it needs to read.

## Work

- Delegate each piece of real work (code changes, long research, test runs) to a worker session with the `claude-code-kanban:dispatch` skill. Give it a self-contained task and ask it to report back to you.
- Continue the worker that has the context before you start a new one: SendMessage when it runs, `dispatch resume` when it stopped.
- When a decision or a meeting changes a worker's task, tell that worker.
- Do small lookups yourself.
- When a worker reports, check the result, update the pad, and tell the user what changed.

## Board

When the hook says the board still shows an earlier session as the lead, move the project to this one:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/projects.mjs" board
```
