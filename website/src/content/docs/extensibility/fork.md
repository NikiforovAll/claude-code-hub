---
title: Change a built-in tool
description: Run your own copy of Kanban, Marketplace, Cost or Memory Diagnoser in place of the built-in tool, or next to it. Use it when a mod or an app cannot do the job.
---

To change what a built-in tool does, you run your own copy of its source: a fork. You then merge each new version yourself, so check first that a smaller way does not work:

- A change to how Kanban or the hub page looks, or to its page only: write a [mod](/claude-code-hub/extensibility/mods/). When the part you need has no name in the [mod surface](/claude-code-hub/extensibility/mods/#the-mod-surface), [ask for one](https://github.com/NikiforovAll/claude-code-hub/issues).
- A tool that does a different job: write an [app](/claude-code-hub/extensibility/new-app/). It can read the same sessions from disk.

A fork is right for a new button in Cost, a new or changed server route, or a new page on the tool's own API.

The steps below use Kanban. The same steps work for the other tools.

| Tool | Repository | Package |
| --- | --- | --- |
| Kanban | [claude-code-kanban](https://github.com/NikiforovAll/claude-code-kanban) | `claude-code-kanban` |
| Marketplace | [claude-code-marketplace](https://github.com/NikiforovAll/claude-code-marketplace) | `claude-code-marketplace` |
| Cost | [claude-code-cost](https://github.com/NikiforovAll/claude-code-cost) | `claude-code-cost` |
| Memory Diagnoser | [claude-code-memory](https://github.com/NikiforovAll/claude-code-memory) | `claude-code-memory-explorer` |

## 1. Clone the version your hub runs

Clone the repository and check out the tag of the version that your hub runs. The app launcher (<kbd>Ctrl+Alt+A</kbd>) shows the version of each tool. Use it in place of `7.46.0` on this page. Make a branch for your change:

```bash
git clone https://github.com/NikiforovAll/claude-code-kanban kanban-fork
cd kanban-fork
git checkout -b my-board v7.46.0
npm install
```

The hub does not run `npm install` for you. Run it again after each change to `package.json`.

Run `npm start` once to make sure that the tool works alone. A fork must work with no hub too.

## 2. Pick the id

Decide if the fork replaces the built-in tool or runs next to it:

| You want | `id` | The built-in tool |
| --- | --- | --- |
| The fork in place of the tool | The built-in id, for example `kanban` | Does not run |
| The fork and the tool, each in its own tab | A new id, for example `kanban-next` | Runs as before |

A fork next to the original is the safer start: the original keeps working, and you can compare the two.

## 3. Change the manifest

Edit `hub-app.json` in the fork. For a fork next to the original, change these fields:

```json
{
  "manifest": 1,
  "id": "kanban-next",
  "name": "Task Board",
  "icon": "layout-dashboard",
  "run": { "entry": "server.js", "defaultPort": 4545 }
}
```

- `id` is the id that you picked in step 2.
- `run.defaultPort` must be a port that no other tool uses. The port is the tool's origin in the browser, so the fork starts with empty `localStorage`.
- Keep `publishes`, `provides` and `actions` only for what the fork still does. See [What the built-in tool gives](#what-the-built-in-tool-gives).

See [The app manifest](/claude-code-hub/extensibility/reference/manifest/) for all the fields.

## 4. Change the code

Each tool is an Express server in `server.js` with a page in `public/`. There is no build step.

- **The page.** `public/index.html`, `public/app.js` and `public/style.css`. Kanban, Cost and Memory Diagnoser mark the parts of these files with `#region` comments, for example `rg "#region" public/app.js`.
- **The hub connection.** The `HUB_INTEGRATION` region in `public/app.js` connects to the hub with the [SDK](/claude-code-hub/extensibility/reference/sdk/). A new page loads `/vendor/claude-hub-sdk.js` as the first element in `<body>` and calls `ClaudeHub.connect()`.
- **The server API.** The page reads its data from the server, for example `GET /api/sessions` in Kanban. A new page can use the same routes.

Do not edit `public/vendor/claude-hub-sdk.js`. Under the hub, the hub serves its own SDK at that path. The file in the repository is used only when the tool runs alone.

### The files of a new page

A fork that replaces only the page changes few files. This is a new board on Kanban's server:

```text
kanban-fork/
├── hub-app.json          changed: new id, name, icon and port
├── server.js             not changed
├── lib/                  not changed
└── public/
    ├── index.html        replaced: the shell of the new page
    ├── board.js          new: the page (about 820 lines)
    └── board.css         new: the styles (about 260 lines)
```

The old `public/app.js` and `public/style.css` stay in the fork, but the new `index.html` does not load them. This keeps a merge of a new version simple.

## 5. Add it to the hub

Add the fork to the `apps` list in `config.json`. Put it first, so that it is the first tab (<kbd>Alt+1</kbd>):

```json
{
  "apps": [
    { "id": "kanban-next", "path": "C:/dev/kanban-fork" },
    { "id": "kanban" }
  ]
}
```

To replace Kanban, use `"id": "kanban"` in the entry and in `hub-app.json`, and remove the second entry.

Restart the hub. The startup log shows where the fork runs from, and each capability that two tools declare:

```text
kanban-next runs from C:\dev\kanban-fork
kanban and kanban-next both declare capability "terminal"; kanban-next has it. Disable one of them.
```

## 6. Work on the fork

- **A change in `public/`.** Reload the hub page.
- **A change in the server.** Open the app launcher (<kbd>Ctrl+Alt+A</kbd>), select the fork and press <kbd>Ctrl+R</kbd>. The hub does not watch its files.
- **A change in `hub-app.json`.** Restart the hub.
- **Logs.** The hub prints the tool's output with the id in front, for example `[kanban-next]`.

## What the built-in tool gives

When the fork replaces a built-in tool, the hub and the other tools lose what the fork does not keep. Kanban gives:

| What | Manifest | Without it |
| --- | --- | --- |
| The project list | `provides.projects` | <kbd>Ctrl+Alt+P</kbd> has no projects |
| The embedded terminal | `provides.terminal` | No tool has a terminal |
| The open session | `publishes: ["session.changed"]` | An app that subscribes to `session.changed` gets nothing |

The other built-in tools handle actions: Cost handles `session.cost`, Marketplace handles `project.plugins`, and Memory Diagnoser handles `project.memory`. A fork that replaces one of them must handle the same action, or the buttons that call it in other tools go away. See [The built-in tools](/claude-code-hub/extensibility/reference/built-in/).

A fork next to the original can leave these to the original. Only the first tool in tab order gets a capability. See [One tool per capability](/claude-code-hub/extensibility/reference/apps-entry/#one-tool-per-capability).

## Things to know

- **Upgrades.** To get a new version of the tool, merge its tag into your branch, for example `git fetch --tags` and `git merge v<new version>`. Keep your changes in new files where you can, so the merge has fewer conflicts.
- **The SDK.** Under the hub, the fork always runs the hub's SDK, not the copy in its `public/vendor`. See [The SDK](/claude-code-hub/extensibility/reference/sdk/).
- **Sharing.** With a new id, a fork is an [app](/claude-code-hub/extensibility/new-app/), and others can install it as one. `ext install` refuses a built-in id.

## A few lines only: patch the package

This is a last resort. A patch applies to one version of the package, so you make it again after an upgrade. Use it when the change is a few lines and you do not want to keep a clone.

1. Make a folder, for example `kanban-patched`, with this `package.json`. Use the exact version that your hub runs:

   ```json
   {
     "name": "kanban-patched",
     "private": true,
     "bin": { "claude-code-kanban": "node_modules/claude-code-kanban/server.js" },
     "scripts": { "postinstall": "patch-package --error-on-fail" },
     "dependencies": { "claude-code-kanban": "7.46.0" },
     "devDependencies": { "patch-package": "8.0.1" }
   }
   ```

   For Kanban, keep `bin`: the hub runs that command to install add-ons and the plugin.

2. Run `npm install`, edit the files in `node_modules/claude-code-kanban`, then save the change with `npx patch-package claude-code-kanban`. Each `npm install` applies it again.
3. Copy `hub-app.json` and, for Kanban, `mod-surface.json` from `node_modules/claude-code-kanban` to your folder. In `hub-app.json`, put `node_modules/claude-code-kanban/` in front of `run.entry` and `plugin.marketplace`. Keep the `id`.
4. Point the tool at the folder in the `apps` list, then restart the hub:

   ```json
   { "id": "kanban", "path": "C:/dev/kanban-patched" }
   ```

Kanban uses a service worker, so the first load after a change can show the old files. Reload the page.
