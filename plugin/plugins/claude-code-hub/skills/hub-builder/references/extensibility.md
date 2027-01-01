# Extend the hub

Pick the kind first, then read its page. Pages are under `https://nikiforovall.blog/claude-code-hub/`. The sections after the table are for an app or a changed built-in tool, because the hub runs both from an `apps` entry.

## Pick the kind

Ask these questions in order and stop at the first yes. When a request has two parts, ask them for each part.

| # | Question | Kind | Page |
|---|---|---|---|
| 1 | Is it a page inside Kanban, beside a session's terminal? | **Add-on**: `addon.json` and a server that Kanban starts. On the dock rail, or a tab in Kanban's own tab row | `extensibility/add-ons/`, example `extensibility/examples/second-opinion/` |
| 2 | Can CSS, a color theme or a little JS in the hub page or Kanban do it, with no server change? | **Mod**: `mod.json`. CSS and JS reach only the hub page and Kanban, a theme reaches every tool | `extensibility/mods/` |
| 3 | Does it do a different job from the built-in tools, on a screen of its own? | **App**: `hub-app.json` and a server that the hub starts, in a hub tab | `extensibility/new-app/`, example `extensibility/examples/inspector/` |
| 4 | Is it only for Claude Code, with no page: skills, hooks, commands, subagents or an MCP server? | **Skills**: `mod.json` with a `plugin` and `"targets": {}` | `extensibility/skills/` |
| 5 | Every answer is no | **Change a built-in tool**: a fork, with an `apps` entry that has a `path` | `extensibility/fork/` |

- A hub tab that follows the open session is an app: it subscribes to `session.changed`. So is a view over all sessions, which reads the transcripts in `<CLAUDE_CONFIG_DIR>/projects`.
- A new control or view in Cost, Marketplace or Memory, and any server route, is a change to a built-in tool.
- An app can bring a mod and skills, and a mod or an add-on can bring skills: name the plugin in the `plugin` field of its manifest. An add-on with a `plugin` needs `"requires": { "hub": "1.50.0" }`, because an older hub ignores the field. When Claude only needs to know how to use the add-on's page, write that in `agent` and bring no plugin. A folder has one main manifest.
- Build an add-on with the skill of Kanban's plugin, `/claude-code-kanban:addon build <what the page shows>`. It writes the page, the server and the `addon.json`, and puts the add-on on the dock. Its server must listen on `PORT`: the port in `url` is only the preferred one, and Kanban gives each add-on its own. Its `icon` is one or two characters, or an SVG file in the folder (`icon.svg`, a line icon with `viewBox="0 0 24 24"`, at most 16 KB). Run `claude-code-hub ext install <dir>` only for an add-on that is not on the dock yet.
- A theme to share is a mod with `themes`. A theme that only this user will use goes in `themes.json`: [`themes.md`](themes.md).
- Patching the npm package is the last resort of a built-in tool change, for a few lines: the last section of `extensibility/fork/`.

Tell the user which kind you picked and why before you write files.

## The apps entry

`<hub-dir>/config.json` (`--hub-dir`, else `CLAUDE_HUB_DIR`, else `~/.claude-hub`) has `apps: [{id, path?, enabled?, port?}]`. Page: `extensibility/reference/apps-entry/`. The other keys of the file (`configDirs`, `activeConfigDir`, `terminal`, `keys`) are in `reference/configuration/#the-config-file`, and `keys` in [`keys.md`](keys.md); keep them as they are.

An entry points the hub at your folder, so you add or change a tool and leave the hub as it is.

For a new app, run `npm install` in its folder, then `claude-code-hub ext install <dir>`: it writes the entry and installs the app's plugin. Then restart the hub. Edit the list by hand for a fork with a built-in id, the tab order or a port:

1. Open `config.json` and add the `apps` key if it is not there.
2. Add one entry per change:

   ```json
   {
     "apps": [
       { "id": "kanban-next", "path": "C:/dev/kanban-fork" },
       { "id": "kanban", "enabled": false },
       { "id": "inspector", "path": "C:/dev/inspector", "port": 3560 }
     ]
   }
   ```

   The first two entries replace Kanban: the fork runs under its own id, and the original is off, so the fork gets Kanban's capabilities. A built-in id with a `path` does the same in one entry (see the rules below). The third adds a new app as a tab, on a fixed port. To run a fork next to the original, keep `{ "id": "kanban" }` enabled.
3. Make the `id` in the folder's `hub-app.json` the same as the entry's `id`, or the hub skips the app.
4. Run `npm install` in the app folder.
5. Restart the hub, because it reads the list at startup only. The startup log names each skipped app and why, and each conflict.

Rules:

- `path` is the folder with `hub-app.json`: absolute, or relative to the folder of `config.json`. The hub does not expand `~`.
- A built-in id (`kanban`, `marketplace`, `cost`, `memory`) with a `path` runs that folder in place of the tool, with no second entry. A new id needs a `path` and runs as an extra tab.
- Listed apps come first in list order, then the unlisted built-ins in default order. Tab order is also the `Alt+1`…`Alt+9` order (`⌃⌥1`…`⌃⌥9` on macOS).
- `enabled: false` removes the app: no process, tab or port, and its actions and capabilities go to no one.

## The launch

For each config dir, the hub runs `run.entry` with its own Node and an IPC channel, and restarts it up to 5 times in 60 s. The working dir is the hub's folder, so the app resolves its files from `__dirname`. Page: `extensibility/reference/apps-entry/#launch`.

The app server must:

1. Call `require(process.env.HUB_SDK_SERVER).mount(app)` before it serves static files, when the variable is set.
2. Listen on `PORT` (`0`, any free port) and `HOST`, and print one stdout line that matches `/running at http:\/\/localhost:(\d+)/i` with the real port, within 20 s.
3. Allow framing by the hub origin: no `X-Frame-Options`, no blocking `frame-ancestors`.
4. Work with no hub.

The browser sees the app on a proxy port (`--<id>-port`, else the entry's `port`, else `run.defaultPort`). That port is the app's origin and keys its `localStorage`, so a busy port falls back to a random one and the app starts with empty storage for that run. Give each app its own `defaultPort`.

After a server change, restart the app: `Ctrl+Alt+A`, select it, `Ctrl+R`. After a change in `public/`, reload the page. A change to `hub-app.json` or `config.json` needs a hub restart.

## The manifest

`hub-app.json` declares how to run the app and what it offers: `manifest: 1`, `id`, `name`, `icon` (a Lucide name), `run.entry` (inside the folder; a path into `node_modules` is fine), `run.defaultPort`, `loading.verbs`, `publishes`, `actions.handles`, `provides`, `keys.keeps`, `plugin` (`{marketplace, name, install?}` of a Claude Code plugin the app ships; the app launcher shows its state), `requires` (`{hub, node, apps}`), `listing` (the text of its registry page). To share an app, package it as an extension: [`extensions.md`](extensions.md). The hub reads it before the app runs and skips the app, with a log line, when it breaks a rule. Page: `extensibility/reference/manifest/`.

A fork starts from the tool's own `hub-app.json`, at the root of its repo and its npm package, and changes `id`, `name` and `run.defaultPort` to run next to the original. Page for what each built-in declares: `extensibility/reference/built-in/`.

## The SDK

The page loads `/vendor/claude-hub-sdk.js` as the first element in `<body>`, a classic script, and calls `ClaudeHub.connect()`. Under the hub, `mount()` serves the hub's client at that URL, so the app always runs the hub's SDK. Alone, the app serves its own copy of the stub (`packages/claude-hub-sdk/src/stub.js`, copied by `npm run sdk:sync -- <app folder>` in a hub clone), which has the same API and does nothing. Page: `extensibility/reference/sdk/`.

The SDK writes the hub's color variables (`--accent`, `--bg-surface`, …) on `document.body`, so the app's CSS reads them and follows every hub theme, the user's own themes too. `bindTheme` keeps light/dark and the color theme in step. `onActive` tells a hidden tab to pause polling. The SDK forwards the hub's keys by itself; an element that eats keys first, such as a terminal, asks `forwards(e)`. An app that uses a `Ctrl+Alt` combo of its own lists it in `keys.keeps` in `hub-app.json`, for example `{"keeps": ["ctrl+alt+n"]}`, so the hub does not bind it, and the user cannot give it to a hub action in `config.json` `keys`. The user can change the hub's own keys there, so an app takes them from `welcome.forward`, never from a fixed list, and a help dialog shows each hub key with `hub.keyLabel(action)`, for example `hub.keyLabel('hub.projectPicker')` → `['Ctrl', 'Alt', 'P']`. Page: `extensibility/reference/manifest/#kept-keys`.

An app that has user preferences lists them in `settings` of `hub-app.json` (`boolean`, `choice`, `text` or `folder`, each with `key`, `label` and `default`). The hub shows them in its settings modal (`Ctrl+,`), stores them in `config.json` once for every config dir, and sends them to the page: read `hub.settings`, or `hub.onSettings(fn)` for the values at welcome and on each change. Alone, the app uses its own defaults. Page: `extensibility/reference/manifest/#settings`.

A mod lists its switches and choices the same way, in `settings` of `mod.json`, and reacts to them itself. The hub gives it a page in the settings modal and puts each value on `<html>` as `data-hub-mod-<mod id>-<key>` for CSS, and in `ClaudeHub.mod.settings` for JS, with the event `settings.changed` on a change. Treat a missing value as the default, because an older hub ignores `settings`. Page: `extensibility/mods/#give-the-mod-settings`.

## Connect to other tools

Apps never talk to each other directly. Each page talks to the hub page through the SDK, and the hub passes the message on. There is no server-to-server channel. Page: `extensibility/reference/connect/`.

- **Topics: one to many, sticky.** The hub keeps the last value and replays it when an app connects or comes on screen. The hub publishes `project.changed` (`{project, encoded, name}` or `null`) and `theme.changed`. An app publishes only the topics its manifest lists in `publishes`. Kanban publishes `session.changed`. Subscribe before the page's `load` event, because the SDK sends the topic list with its hello.
- **Actions: one caller, one handler.** The caller names the action, not the app: `hub.can(name)` decides whether to show the control, `hub.invoke(name, params)` routes it and resolves when routed. The handler declares it in `actions.handles` with a `url` template; with `mode: "message"` a live page gets it through `hub.handle`, else the hub loads the URL, so the handler also reads the params from its query string. The built-in actions are `session.cost` and `agent.cost` (Cost), `project.plugins` (Marketplace) and `project.memory` (Memory Diagnoser).
- **Capabilities: one provider per job.** `provides.projects.path` answers the project palette's list; `provides.terminal.liveWork` answers the open terminals and makes the app the terminal provider, which gets the terminal env and token; the optional `provides.terminal.end` ends the terminals that go on through a hub restart, before a stop. Kanban provides both today.

## First in tab order wins

When two enabled apps declare the same capability, action or port, the first in tab order gets it, and the hub logs the conflict at startup. Use this to take over a built-in action or capability: put your app first, or turn the built-in off.

A replacement must keep what the original gave, or the other tools lose it: Kanban's `projects`, `terminal` and `session.changed`, and each other tool's action. A tool that runs next to the original can leave these to it. Page: `extensibility/fork/#what-the-built-in-tool-gives`.

## Check

An app or a fork is done when:

- The hub startup log shows `<id> runs from <folder>` and no skip or conflict line for it.
- Its tab shows at the expected `Alt+N` (`⌃⌥N` on macOS), and what it publishes, handles or provides reaches the other tools.
- It still runs alone, with the stub.
