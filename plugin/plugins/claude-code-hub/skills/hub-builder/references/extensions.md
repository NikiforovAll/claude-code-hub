# Extensions

An extension is a folder that `claude-code-hub ext` installs, updates and removes: an add-on (`addon.json`), a mod (`mod.json`), an app (`hub-app.json`) or skills (`mod.json` with a `plugin`). To make one, pick its kind in [`extensibility.md`](extensibility.md#pick-the-kind). Page: `extensibility/extensions/`.

- `ext install <name>` finds the extension in a registered folder, else in the registry, and then installs the GitHub source it lists, as below. For a folder in the current dir, use `./<name>`.
- `ext install github:<owner>/<repo>[/<folder>][@<commit or branch>]` clones it into `<hub dir>/extensions/<id>` (needs `git`), installs its npm dependencies with install scripts off, and installs its plugin.
- `ext install <dir>` makes it a *linked* extension: the hub runs it from that folder in place and copies nothing.
- `ext register <folder>` shows the user's own extensions in the `+` list of the app launcher, marked **Local**, and installs nothing. The folder is one extension, or has one in each direct subfolder. The user then installs one from the list, or with `ext install <id>`. `ext list` shows what is left out and why. `ext unregister <folder>` takes the folder off the list and keeps what is installed. Use it when the user keeps personal extensions in one place, such as dotfiles.

A dock add-on (`"kind": "addon"`) goes in every session. When the user wants it in this session only, add `--scope session`, and run the same command in each other session that needs it. When the user wants it for this project, add `--scope project`: it goes in every session of the project, with the worktrees of its repo. The skills that an add-on brings are for every session of the config dir in all cases. `ext list` shows the add-ons that are already downloaded.

`claude-code-hub ext` prints the commands and their options. In a clone of the hub, run `node server.js ext …` from the clone.

## Find

Fetch the registry index, `https://nikiforovall.blog/claude-code-hub/extensions.json`, and match the user's need against each entry's `tagline`, `description` and `tags`. Done when the user has the `page` link of every match, or knows the registry has none.

## Install

1. **Trust.** An extension runs as the user with no sandbox, and its plugin can run hooks in every Claude Code session. Tell the user that, name the repository and the plugin, and wait for a yes.
2. **Run** the entry's `install` command, `claude-code-hub ext install <id>`. A failed step deletes the clone and leaves `config.json` as it was, so fix the cause (see Failures) and run the command again.
3. **Load it.** An app or a mod needs a hub restart, an add-on needs none, and a plugin needs a new Claude Code session. An app gets the next tab. `"deferredStart": true` in its `apps` entry makes it start when the user first opens it, or from the app launcher (`Ctrl+Alt+A`, select it, `Ctrl+S`).

Done when `claude-code-hub ext list` shows the id with its source and its plugin `ok`.

For an extension outside the registry: step 1, `claude-code-hub ext install github:<owner>/<repo>[/<folder>]`, step 3. For a folder on disk, the user's own included: step 1, `npm install` in the folder when its `package.json` has dependencies, `claude-code-hub ext install <dir>`, step 3.

A linked extension lives in its folder: to move it, `ext remove <id>`, move the folder, `ext install` again.

## Develop

A linked extension is the dev loop: the hub runs the code where the user edits it.

| Changed | Then |
|---|---|
| App code, or an add-on's server | Restart it: `Ctrl+Alt+A`, select it, `Ctrl+R` |
| Plugin | A new Claude Code session, or `/reload-plugins`. If the old text is still there, run `claude-code-hub ext update <id>` first: it reinstalls even at the same version |
| `hub-app.json`, or a mod's files | Restart the hub |
| `addon.json` or its icon file | Restart the add-on (`Ctrl+Alt+A`, select it, `Ctrl+R`): every session and project that has it gets the new details. With no `run`: `claude-code-hub ext update <id>` |

## Share

Push the folder to a public GitHub repo and give others `claude-code-hub ext install github:<owner>/<repo>[/<folder>]`. The registry lists an extension by pull request, and its manifest needs `listing.tagline`. Page: `extensibility/extensions/#share-an-extension`.

## Manage

- **Another config dir.** Claude Code loads plugins per config dir: `ext install <id> --dir <config dir>`. It works for a built-in tool too (`ext install kanban`), and is safe to run again.
- **Update.** `ext update <id>` moves a GitHub extension to the tip of its branch (a pinned commit stays), installs its dependencies and plugin again, updates an add-on in every session and project that has it, and goes back to the old commit when a check fails. Then load it as the Develop table says for what changed.
- **Remove.** `ext remove <id>` takes an add-on out of Kanban and removes the plugin and its marketplace (unless another plugin from it is installed), in each config dir it was added to. It also removes the entry in the hub, deletes the clone of a GitHub extension, and keeps a linked folder. An app or a mod needs a hub restart after it, an add-on does not.
- `ext update` acts only on entries that `ext install` added. `ext remove` also takes a built-in tool's id (`cost`, `memory`, `kanban`): it removes only the plugin from the config dir, and the tool stays.

## Failures

- **⚠ on the app's row in the app launcher**, or a plugin state other than `ok` in `ext list` (`missing`, `disabled`, `mismatch`): a click on the ⚠ opens the update window, which fixes it. So does `ext install <id>`. The skills of Cost and Memory are optional, so a missing one shows no ⚠. They install from the hub's own marketplace, as `cost-dashboard@claude-code-hub` and `memory-diagnoser@claude-code-hub`.
- **`Cannot register the plugin: marketplace "<name>" is registered from <path>`**: another folder already uses that marketplace name. The line ends with a `claude plugin marketplace remove` command; ask the user before running it, because it removes that marketplace's plugins.
- **`it needs hub <x>` or `it needs Node <x>`**: upgrade the hub (`npm i -g claude-code-hub`) or Node. When it names an app that is off, turn that app on in the `apps` list of `config.json`.
- **`git is not on PATH`**: install git, or clone the repo by other means and pass the folder.
- **`git clone failed`**: the repo name is wrong, or the repo is private and git has no credentials for it.
- **`Only a registry name, a github: source or a local folder installs`**: the source is `npm:` or a URL. Write it as `github:<owner>/<repo>[/<folder>]`.
- **`Cannot read the registry`**: no network, or the site is down. Install with the entry's `source` from the registry page: `ext install github:…`, plus `@<sha>` for a pinned entry.
- **`is not an app the hub runs, a folder, or an extension in the registry`**: the name is wrong. Find it in the registry (see Find).
- **The app is missing from the launcher after a restart**: the hub startup log names each skipped app and why.
