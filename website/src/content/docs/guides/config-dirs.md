---
title: Use more than one config dir
description: Switch the hub between Claude config dirs, for example a work dir and a personal dir, and keep each set of tools running.
---

Claude Code keeps its settings, sessions, and plugins in a config dir: `~/.claude` by default, or the dir in `CLAUDE_CONFIG_DIR`. If you use more than one, for example one for work and one for personal projects, the hub can show the tools for each dir.

## Switch the config dir

Press <kbd>Ctrl+Alt+W</kbd> to open the config-dir palette. It lists the dirs you added, and the active dir has an **active** label.

When the palette opens, the dir you used before the active one is selected. So <kbd>Ctrl+Alt+W</kbd> then <kbd>Enter</kbd> switches back to it.

## Switch with one key

To make <kbd>Ctrl+Alt+W</kbd> switch to the previous dir at once, with no palette, open the [hub settings](/claude-code-hub/reference/configuration/#hub-settings) with <kbd>Ctrl+,</kbd> and set **Ctrl+Alt+W does** to **Swap to last dir**. Each press goes back to the dir you used before, so with two dirs the key toggles between them. When there is no previous dir, the key opens the palette. To add or remove a dir in this mode, click **Manage…** in the hub settings.

| Key | Action |
| --- | --- |
| <kbd>↑</kbd>/<kbd>↓</kbd> or <kbd>Tab</kbd> | Move the selection |
| <kbd>Enter</kbd> | Switch to the selected dir |
| <kbd>Ctrl+D</kbd> | Remove the selected dir from the list |
| <kbd>Esc</kbd> or <kbd>Ctrl+Alt+W</kbd> | Close the palette |

When you switch, every tool reloads with the data of the new dir. The hub opens the tool you used last in that dir. In a dir you have not used yet, it stays on the current tool. The window title shows the name of the active dir, for example `work` for `.claude-work`. For the default dir, it shows Claude Code Hub.

## One dir per window

Each hub window has its own active dir. Open the hub in two windows to show two dirs side by side. A switch in one window does not change the other. A window keeps its dir when you reload it and when the hub restarts. A new window opens on the dir you switched to last, in any window.

## Add a dir

Type a path in the palette, for example `~/.claude-work`. An **Add config dir** row appears. Pick it, and the hub checks the folder, adds it to the list, and switches to it.

## Remove a dir

Select a dir and press <kbd>Ctrl+D</kbd>, or click **×** on its row. This removes the dir from the hub's list only. Nothing on disk changes. You cannot remove the active dir of the window you are in. Another window that shows the removed dir reloads on the dir you switched to last, and a message tells you. When the removed dir's Kanban has open terminals, press <kbd>Ctrl+D</kbd> a second time to remove it and end them.

## Each dir has its own set of tools

Each tool reads its config dir once, when it starts. So the hub starts a separate set of the four tools for each dir.

When you switch away from a dir, the hub keeps its set running, so switching back is instant. **Instant switch-back** in the hub settings sets how many sets stay alive, 3 by default; `--pool-size` overrides it for one run. When a new set would go over that number, the hub stops the set you used least recently. It does not stop a set whose Kanban has an open terminal, or a set that a hub window shows. So with more windows open, more sets can run.

The first switch to a dir takes a few seconds, while its tools start.

## The default dir

When the hub starts, it adds one dir to the list if it is not there already: the dir in `CLAUDE_CONFIG_DIR`, else `~/.claude`.

## Hooks for each dir

Kanban's plugin is installed in one config dir. A dir without it shows tasks and sessions, but no live agent activity. To install it for a dir, run:

```bash
claude-code-hub --install --dir ~/.claude-work
```

## Where the list is saved

The list, the active dir and the previous dir are in `~/.claude-hub/config.json`. See [CLI and configuration](/claude-code-hub/reference/configuration/#the-config-file).
