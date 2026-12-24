# pi-binder in OpenCode

The same package is a plugin for [OpenCode](https://opencode.ai) 2. The agent gets the same binder tools, and the binders are the same files in the same folder. So Pi's `/binder` lists OpenCode's binders and the other way round, and a plan can be copied from one to the other. OpenCode 1 is not supported: it has another plugin API.

It works in OpenCode's terminal app and in its desktop app. This page says what differs from Pi. The rest is in [agent-api.md](agent-api.md), [architecture.md](architecture.md) and [viewer.md](viewer.md).

## Use in the terminal

- `/binder`, or `<leader>d` (`ctrl+x`, then `d`), opens the binder of the session in a panel next to the chat. It takes no search text: `l` opens the list of all binders, and `/` searches it.
- To use another key, set `opencodeShortcut` in the config (`false` for none). OpenCode's own `keybinds` setting does not take commands of plugins.
- The prompt's footer shows the binder's steps, open findings, failed checks and PR.
- The viewer reads the binder files itself, so it works only on the machine where the OpenCode server runs. When the terminal is connected to another machine, `/binder` says so. The agent's tools work there as usual.

## Use in the desktop app

- The app asks whether to enable the plugin the first time, and again after each update. This is only for the panel: the agent has its tools either way. The panel asks for one permission, to call pi-binder's own server part.
- `/binder`, or `Cmd+Shift+B` (`Ctrl+Shift+B` on Windows and Linux), opens and closes the panel. Change the key in the app's Settings, under Shortcuts: `opencodeShortcut` is for the terminal only.
- Click a row to open it. A link to a file of the session's folder opens it in the app. Other files are shown in the file manager.
- **All binders** lists the binders. Those of other sessions are read-only.
- **Edit**, on the Plan and Steps tabs, opens the plan document in the panel. `Cmd+S` saves it. An unsaved edit stays while you go to other tabs, binders and sessions, but not when you quit the app. If the agent changed the plan meanwhile, the panel asks before it replaces it.
- When the session's server is on another machine, pi-binder must be installed there (tools and data) and on yours (the panel). Times are then in the server's time zone, and files outside of the session's folder can't be opened: the panel copies their path.
- To turn the panel off, use the plugin's switch in Settings, under Extensions.

OpenCode's API for such panels is experimental. If an update of the app breaks the panel, the tools and the terminal viewer still work. It is tested with OpenCode 2.6.7.

## Configuration

The config is Pi's file, `~/.pi/agent/pi-binder.json`, also when Pi is not installed: both must agree on `storageDir`. `enable`, `openItemsNudge` and `shortcut` do nothing in OpenCode. `editor`, `footerStatus` and `opencodeShortcut` are for the terminal only.

## What the agent sees

- The 11 binder tools are always on, so there is no `binder_enable`. The agent calls them directly, not through Code Mode, and they don't ask for permission. That includes moving an attached file into the binder.
- Their rules are a `# Binder` section at the end of the system prompt. A request without binder tools (for example, of a subagent that may not use them) doesn't have it.
- Before a model step the agent may get one message, shown in the chat as one line:

| Message | When |
|---|---|
| `Binder status` | after a compaction, and at the first step of a session that has a binder already (OpenCode or its server was restarted) |
| `Plan edited by the user` | the user saved the plan since the session was last told, also before a restart. With the status, it is a second message |

## Sessions

- A subagent (a session with a parent) writes into the binder of its topmost parent. Its events carry the name of its agent.
- A fork gets its own binder, linked to the one it was forked from.
- The manifest has `"host": "opencode"` and no `root_session_file`. `entry` of an event is the message id.
- To copy a plan from an OpenCode session, the agent needs the id of its root session, or the start of it.

## The viewers

The tabs and rows are those of Pi's viewer ([viewer.md](viewer.md)). In both, open findings come first, then closed ones, and active records come first, by type, then the replaced and cancelled ones. The terminal viewer has these other differences:

| | |
|---|---|
| `f` | full screen, and back |
| `j` `k` | also move the selection |
| `q` | also closes |
| `y` | copies a file's path, or a binder's session id |

Not there yet: the user's messages and telemetry on the Timeline, plan edits and resetting the plan to a revision, filters, back and forward after a link, removing binders, and image previews. For an OpenCode binder, Pi's viewer has the plan edits, the filters and the previews, and can remove it.

## How it works

The plugin has three parts, which run in different processes:

- **The server part** (`src/opencode/index.ts`) has the tools and the messages. `experimental.step`, OpenCode's hook before each model step, carries the messages.
- **The terminal part** (`src/opencode/tui.tsx`) has the viewer and the footer. It reads the files, and writes the user's plan edit to them. Its one call to the server part tells whether they run on the same machine and use the same folder.
- **The desktop part** (`gui/`) has the panel. It can't read files, so the server part (`src/opencode/panel.ts`) gives it the rows of each tab and saves its plan edits. While it is on screen it asks for changes every 1.5 seconds: Pi and the terminal viewer write binders too, and the server part doesn't hear of that.

The user's edits reach the agent through the event log, whichever viewer wrote them. The server part finds them there: a revision with a human author that the session was not told of yet.

Every client of the OpenCode server can call the methods of `src/opencode/rpc.ts`. So they take only ids, of binders in the storage folder and of artifacts that a binder's events name, and write only the plan of the session's own binder.

In `gui/`:

- `state.ts` is what the panel shows and does, without the app's API; `draw.ts` draws it; `init.ts` connects both to the app.
- The app strips the types and runs the files as they are, so they use only TypeScript that can be stripped.
- Text fields and the `virtualList` are outside of `view.Memo`: in one, a list does not scroll to a row, and a field needs `Editor.Version()` in the memo's version to keep the keyboard.
