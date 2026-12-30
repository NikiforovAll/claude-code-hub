---
name: hubsidian
description: Keep notes in an Obsidian vault that the user reads and comments on beside the session. Use when a task or a project needs notes that outlive a message (plans, decisions, findings, a backlog), when the user asks for a vault, or when a Hubsidian comment arrives.
---

A vault is a folder with `.obsidian/` and Markdown notes. The user reads it in the Hubsidian add-on or in Obsidian. The notes hold everything: there is no list to register them in. Use a vault for notes that belong together and that the user comes back to. For one short answer, use the chat.

The commands are in `scripts/hubsidian.mjs` of this plugin (`../../scripts/hubsidian.mjs` from this skill's folder).

## Start

1. Use the vault the user or the project already has. If there is none: `node <script> new <folder>`. Put it where the project keeps its notes, or ask.
2. Show it in the session, with the full path of the vault. `claude-code-kanban addon list` tells whether the add-on is there:
   - It is: `claude-code-kanban addon set <id> vault=<vault>`. It is for this session; add `--project` only when the user asks for it. When the command says that the user set the vault, keep theirs: write there, or ask the user to open yours.
   - It is not: `claude-code-hub ext install hubsidian --scope session --set vault=<vault>`.

## Write

- One topic per note. Before you add a note, look for the one that covers the topic and update it. Replace what is no longer true.
- The file name is the name the user sees: `Release checklist.md`, not `release-checklist-v2.md`.
- Properties, at the top:

  ```yaml
  ---
  description: One line that tells the user what is in the note
  group: Features
  tags: [release]
  created: 2026-01-15
  updated: 2026-01-20
  ---
  ```

  Give each note a `description`. `group` is the header the note is listed under; without it, the folder is. Set `updated` when the content changes. Quote a value that has `: ` or starts with `[`.
- Link with `[[Release checklist]]` where a reader needs the other note to go on, not at each mention.
- `index.md` (or `project.md`) is the first page: what the vault is about, and a link to each note with a few words. Its order is the order of the list. Update it when you add, rename or remove a note.

When you finish, run `node <script> check <folder>`. Fix every broken link. Notes that nothing links to belong in the index; fill in missing descriptions.

## Comments

The user's comments arrive as one prompt. It starts with the full path of the `vault` that they are about, which can be one that the user picked. Each comment has an `id`, the `note`, the `heading` above, the `quote` as the page shows it, and the `line` where that block starts. An empty quote is about the whole note.

For each comment, change the note or decide on an answer, then send one `result` request with a new request id. One file can hold them all:

```bash
claude-code-kanban addon send hubsidian - <<'EOF'
{"requests": {
  "<comment id>-1": {"input": "result", "data": {"comment": "<comment id>", "state": "done", "text": "Moved to Decisions"}}
}}
EOF
```

- `done`: you need nothing from the user. You made the change, you answered a question, or you left the note as it is and say why. An answer that only informs is `done`.
- `reply`: you need an answer before you can go on. Ask one clear question.

The tab shows the user how many comments need them, and each `reply` counts until they answer or resolve it. So do not use `reply` to inform.

An `answer` is the user's word on your result. Act on it and send a new result for the same comment, under a new request id (`-2`). Do not write comments or your replies into the notes.

The user can resolve or delete a comment, also one that you have not answered. You get no message about it. Its id is then in `resolved` or `deleted`, in the data of `claude-code-kanban addon read hubsidian`. Do nothing for it, and send no result and no data. The ids in `drafts` are comments that the user still writes: wait until they arrive.
