# pi-binder

![pi-binder](./docs/images/banner.jpg)

A [Pi](https://pi.dev) extension that gives each agent session a **binder**: one place where the plan, review findings, checks, decisions and evidence of the work are kept.

It does two things:

- **Shared memory for the agent.** The plan, its steps, open findings and decisions live outside the context window. They survive compaction and resume, and subagents can read and write the same binder as their parent.
- **An audit trail you can read.** Open `/binder` to see what was done, what reviewers found and how it was fixed, which checks passed, which decisions were made, and the evidence (logs, screenshots, videos) attached to each item.

<img src="./docs/images/timeline.png" alt="Timeline" width="49%"> <img src="./docs/images/steps.png" alt="Steps" width="49%">

## Install

```
pi install npm:pi-binder
```

## Use

- Ask the agent to plan or record its work in the binder. It turns the tools on with `binder_enable` (the only tool active by default, so an unused binder costs no prompt text).
- `/binder` opens the viewer: Timeline, Plan, Steps, Findings and Artifacts. The footer shows the keys. Press `e` on the Plan tab to edit the plan yourself; the agent sees your changes with the next prompt.
- `/binder <search>` opens another binder by repo, branch, PR, title or session id.

### Subagents

A subagent writes into its root session's binder when it has the binder tools. With [pi-subagents](https://github.com/nicobailon/pi-subagents), list the tools and load the extension in the agent file:

```markdown
---
name: reviewer
tools: read, grep, find, ls, bash, binder_status, binder_get, binder_add_findings, binder_update_finding, binder_add_verifications
subagentOnlyExtensions: /Users/you/.pi/agent/npm/node_modules/pi-binder/src/index.ts
---
```

## Configuration

Optional `~/.pi/agent/pi-binder.json` (plain JSON: leave out the comments). Every key is optional; all values but `editor` are the defaults:

```jsonc
{
  "editor": "code -g {file}:{line}",
  // "auto": on when the session has a binder, "always", or "manual" (binder_enable).
  "enable": "auto",
  // After a run, remind the agent of steps in progress and open findings.
  "openItemsNudge": true,
  // Where binders are stored: <storageDir>/<root-session-id>/.
  "storageDir": "~/.pi/binder",
  // Attached files are moved into the binder ("move") or copied ("copy").
  "artifacts": "move"
}
```

Binders are plain files (`events.jsonl`, `manifest.json`, `artifacts/`). Nothing is deleted automatically.
