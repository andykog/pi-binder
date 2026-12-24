# pi-binder in OpenCode

The same package is a plugin for [OpenCode](https://opencode.ai) 2. The agent gets the same binder tools, and the binders are the same files in the same folder. So Pi's `/binder` lists OpenCode's binders and the other way round, and a plan can be copied from one to the other. OpenCode 1 is not supported: it has another plugin API.

This page says what differs from Pi. The rest is in [agent-api.md](agent-api.md), [architecture.md](architecture.md) and [viewer.md](viewer.md).

## Use

- `/binder`, or `<leader>d` (`ctrl+x`, then `d`), opens the binder of the session in a panel next to the chat. It takes no search text: `l` opens the list of all binders, and `/` searches it.
- To use another key, set `opencodeShortcut` in the config (`false` for none). OpenCode's own `keybinds` setting does not take commands of plugins.
- The prompt's footer shows the binder's steps, open findings, failed checks and PR.
- The config is Pi's file, `~/.pi/agent/pi-binder.json`, also when Pi is not installed: both must agree on `storageDir`. `enable`, `openItemsNudge` and `shortcut` do nothing in OpenCode.

The viewer reads the binder files itself, so it works only on the machine where the OpenCode server runs. When the terminal is connected to another machine, `/binder` says so. The agent's tools work there as usual.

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

## The viewer

The tabs and rows are those of Pi's viewer ([viewer.md](viewer.md)), with these differences:

| | |
|---|---|
| Findings | open ones first, then closed ones (there is no filter) |
| Records | active ones by type, then the replaced and cancelled ones |
| `f` | full screen, and back |
| `j` `k` | also move the selection |
| `q` | also closes |
| `y` | copies a file's path, or a binder's session id |

Not there yet: the user's messages and telemetry on the Timeline, plan edits and resetting the plan to a revision, filters, back and forward after a link, removing binders, and image previews. For an OpenCode binder, Pi's viewer has the plan edits, the filters and the previews, and can remove it.

## How it works

The plugin has two parts, which run in two processes:

- **The server part** (`src/opencode/index.ts`) has the tools and the messages. `experimental.step`, OpenCode's hook before each model step, carries the messages.
- **The terminal part** (`src/opencode/tui.tsx`) has the viewer and the footer. It reads the files, and writes the user's plan edit to them.

They share the event log and nothing else. The server part finds the user's edit there: a revision with a human author that the session was not told of yet. The one call between them (`src/opencode/rpc.ts`) tells whether they run on the same machine and use the same folder.
