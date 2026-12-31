---
name: excalidraw
description: Work on a drawing together with the agent, on an Excalidraw canvas beside the session.
argument-hint: "[what to draw or change]"
disable-model-invocation: true
---

Request: $ARGUMENTS

The Excalidraw tab shows a drawing, and you and the user change it at the same time. Both work on one `.excalidraw` file: the tab shows your change a moment after you write the file, and it writes the user's changes to the file about half a second after they stop.

The commands are in `scripts/excalidraw.mjs` of this plugin (`../../scripts/excalidraw.mjs` from this skill's folder). Without arguments it prints the help, with the fields of a shape.

## The list

Each session has a list of drawings, from any folder. One of them is open in the tab.

- `list` prints the list, the open drawing and the folder for new drawings.
- `draw` puts its drawing on the list. For a file that you wrote yourself, use `add <file>`. Both open the drawing only when no other one is open.
- `open <file>` replaces what the user looks at.
- A file outside the project and outside the folder for new drawings is refused until the user opens it with **Open…** in the tab.
- The setting `folder` is the folder for new drawings: a path in the project or a full path, `drawings/` by default. `claude-code-kanban addon set <id> folder=<path>` changes it for this session, with `--project` for the project and with `--global` for every session.

Without the add-on in the session, `claude-code-hub ext install excalidraw --scope session` adds it.

## Read

- `outline <file>` prints one line for each shape, with its `id`. The file itself is large. The user can have changed it since you last read it.
- `view <file>` makes a picture and prints its path. `--ids a,b` shows only these shapes.

## Write

- `draw <file> --shapes -` adds shapes from a JSON list, and `draw <file> --mermaid -` adds a diagram from Mermaid text. Each call adds to what is there, so you can build a drawing in steps while the user watches. `--replace` empties the drawing first. `draw` needs the tab to be open.
- You can also edit the file. Keep each `id`: a shape with a new `id` is a new shape. The words of a label are in `text` and `originalText` of the text shape. Arrows and labels follow a box that you move. A new shape needs `type`, `id`, `x`, `y`, `width` and `height`, and a text needs `text`; the tab fills in the rest. `files` holds the images.
- When an edit fails because the file changed, the user was faster. Read that part again and repeat the edit.
- When both change the same shape at the same time, the user's version stays.
