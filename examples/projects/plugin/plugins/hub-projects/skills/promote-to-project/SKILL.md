---
name: promote-to-project
description: Make this session the lead of a project, end that role, or list projects. Use only when the user asks to promote a session or to start, take over or end a project.
argument-hint: "[project name] | --demote"
---

# Promote this session

With `--demote`, or when the user asks to undo the promotion or end the role, run only this and tell the user what it says:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/projects.mjs" demote
```

Otherwise promote the session. Pass a name only when the user gave one; without it, the script uses the session's title.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/projects.mjs" promote "<name>"
```

Do what the output says, then set the project up:

1. Fill the scratchpad the output names: choose a layout that fits this project, as the `hub-projects:lead-project` skill describes, and write down what this conversation established. Copy specs that are still in use from the temporary scratchpad into the project folder, next to the pad.
2. Put this session on the board: run the script with `board`. When Kanban does not answer, say so and go on.
3. Find the sessions that already work for this one: the ones this conversation dispatched or messages. Ask the user which belong to the project, and note in the pad what each one works on.
4. Tell the user the project name, how you understand the project and the layout you chose, and which work you would delegate first.

When another session leads the project and the user wants this one to replace it, add `--take-over` with that project's name. To see all projects, run it with `list`.
