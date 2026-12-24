# pi-binder

![pi-binder](https://raw.githubusercontent.com/andykog/pi-binder/main/docs/images/banner.jpg)

**Never lose track of what your coding agent is doing.**

pi-binder gives each [Pi](https://pi.dev) or [OpenCode](https://opencode.ai) session a **binder**: a persistent record of its plan, progress, review findings, decisions, checks and evidence.

It does two things:

- **Persistent memory for the agent.** The plan, progress, open findings and decisions survive compaction and resume, and subagents share them.
- **Visibility for you.** Open `/binder` to see what the agent planned and did, which decisions it made and how it verified its work.

## Get started

1. Install the extension:

   ```
   pi install npm:pi-binder
   ```

2. Give Pi a task:

   ```
   Find one small improvement in this repository. Plan it in the binder, implement it, record your decisions and verify it.
   ```

3. See the result: type `/binder` or press `Ctrl+Alt+B`.

### In OpenCode

Needs OpenCode 2. Install the plugin, then give OpenCode the same task and type `/binder`:

```
opencode plugin add pi-binder
```

In the desktop app, OpenCode asks whether to enable the plugin, and again after an update: that is for the binder panel. Open it with `/binder` or `Cmd+Shift+B` (`Ctrl+Shift+B` on Windows and Linux).

Pi and OpenCode share their binders. The OpenCode viewers do not have everything that Pi's has yet: see [pi-binder in OpenCode](https://github.com/andykog/pi-binder/blob/main/docs/opencode.md).

## What's in a binder


https://github.com/user-attachments/assets/ceaf2ed8-28db-498c-bda7-7ade207b4c97


| Item | What it is | States |
|---|---|---|
| **Plan** | One Markdown document: free plan text, then numbered steps. Every change is a new revision. | — |
| **Step** | One numbered task of the plan, with an optional description. A step whose title changes goes back to pending. | pending, in progress, done, blocked, cancelled |
| **Finding** | Something to fix or answer: a review finding, or outside feedback such as a PR comment. Can point to a file, line and step, and holds a reply thread. | open, blocked, resolved, cancelled |
| **Verification** | A check that was run (tests, lint, a manual check) and its result. Linked to a step, it is that step's evidence; a later run is a new verification. | pass, fail, blocked, cancelled |
| **Record** | Context that is not a task: a *requirement*, *decision*, *note*, *deviation* (work done differently from the plan, or work no step covers), or *pr* (the pull or merge request the agent opened). | active, cancelled, replaced |
| **Artifact** | A file attached to a finding, verification or record (log, screenshot, video), kept in the binder. | — |

Every item has an author: the agent, a subagent, or you.

## Use

- Ask the agent to plan or record its work in the binder. The binder tools are on in every session by default. With `"enable": "auto"` or `"manual"`, only `binder_enable` is on until it is needed, so an unused binder costs no prompt text.
- `/binder` (or `ctrl+alt+b`) opens the viewer: Timeline, Plan, Steps, Findings, Records and Artifacts.
- To continue another session's work, ask the agent to "copy the plan from session `<id>`".
- You can tune what the agent records in the binder with instructions, e.g. in `AGENTS.md`.

### Use with subagents

A subagent writes into its root session's binder when it has the binder tools. With [pi-subagents](https://github.com/nicobailon/pi-subagents), list the tools and load the extension in the agent file:

```markdown
---
name: reviewer
tools: read, grep, find, ls, bash, binder_status, binder_read_plan, binder_get, binder_add_findings, binder_update_finding, binder_add_verifications
subagentOnlyExtensions: /Users/you/.pi/agent/npm/node_modules/pi-binder/src/index.ts
---
```

## Configuration

`~/.pi/agent/pi-binder.json`, for Pi and OpenCode; every key is optional:

```jsonc
{
  // Opens files in this command instead of Pi's editor ($VISUAL, $EDITOR).
  "editor": "code -g {file}:{line}",
  // "always" (default), "auto": on when the session has a binder, or "manual" (binder_enable).
  "enable": "always",
  // After a run, remind the agent of steps in progress and open findings (default false).
  "openItemsNudge": false,
  // Show the binder's steps, open findings, failed checks and PR in Pi's footer (default true).
  "footerStatus": true,
  // Where binders are stored, as <storageDir>/<root-session-id>/: "~/.pi/binder" (default).
  "storageDir": "~/.pi/binder",
  // Attached files are moved into the binder ("move", default) or copied ("copy").
  "artifacts": "move",
  // Key that opens /binder: "ctrl+alt+b" (default), another key, or false for none.
  "shortcut": "ctrl+alt+b",
  // The same in OpenCode: "<leader>d" (default), another key, or false for none.
  "opencodeShortcut": "<leader>d",
  // The tab a binder opens on the first time: "timeline" (default), "plan", "steps", "findings", "records" or "artifacts".
  "defaultTab": "timeline"
}
```

Binders are plain files (`events.jsonl`, `manifest.json`, `artifacts/`). Nothing is deleted automatically. In the binder list (`/binder`, then `l`), `x` moves a binder to the OS trash and `X` deletes it for good, both after you confirm.

## How it works

- [What the agent sees](https://github.com/andykog/pi-binder/blob/main/docs/agent-api.md)
- [How the binder works](https://github.com/andykog/pi-binder/blob/main/docs/architecture.md)
- [The /binder viewer](https://github.com/andykog/pi-binder/blob/main/docs/viewer.md)
- [pi-binder in OpenCode](https://github.com/andykog/pi-binder/blob/main/docs/opencode.md)
