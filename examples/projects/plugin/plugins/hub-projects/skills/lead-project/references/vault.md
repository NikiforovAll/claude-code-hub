# The vault of a project

## Layout

**Fit the layout to the project**, from what it keeps coming back to. A daily meeting routine may want a note per topic and a list of commitments; a migration may want a note per component and a cut-over plan. Start with `project.md` and add a note when there is something to put in it. Unless the project asks for another layout, use this one:

- A folder per area, with one note per feature or topic. The note holds its behavior, decisions with reasons, rejected ideas and traps.
- `backlog/` with one note per open item, whose `status` property is `open`, `later` or `skipped`, and a `.base` file that shows them as a table. Agreed work is on the task list, not here.

## What to keep

Always keep the user's decisions and their reasons, the rejected ideas, and the traps that cost time. Behavior the user chose is a decision, also when the code shows it. Drop what changes often and is not useful: finished steps, test counts, install state, and versions or commit state that git or a registry shows. When unsure, move the text to `archive/` next to `knowledge` and tell the user. Delete `archive/` only when the user agrees, also in a cleanup.

## Tidy

1. Move each result, with its decisions, reasons, rejected ideas and follow-ups, to the note for its area. Delete the finished entries and replace the facts they made old. Before a cleanup, also move what is worth keeping from the working files.
2. Check that `project.md` and the open items are still right: look in git, on the board and in worker reports, and ask the user about the rest in one message.
3. Run `check` of the Hubsidian script on the vault and fix the broken links.

Tell the user in one line when a tidy changed something.

## Restructure

Propose the change once. After the user approves, make it and fix the links and paths.
