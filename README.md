# pi-binder

![pi-binder](./docs/images/banner.jpg)

A [Pi](https://pi.dev) extension that gives each agent session a **binder**: one place where the plan, review findings, checks, decisions and evidence of the work are kept.

It does two things:

- **Shared memory for the agent.** The plan, its steps, open findings and decisions live outside the context window. They survive compaction and resume, and subagents can read and write the same binder as their parent.
- **An audit trail you can read.** Open `/binder` to see what was done, what reviewers found and how it was fixed, which checks passed, which decisions were made, and the evidence (logs, screenshots, videos) attached to each item.

<img src="./docs/images/timeline.png" alt="Timeline" width="49%"> <img src="./docs/images/steps.png" alt="Steps" width="49%">

## What's in a binder

| Item | What it is | States |
|---|---|---|
| **Plan** | One Markdown document: free plan text, then numbered steps. Every change is a new revision. | — |
| **Step** | One numbered task of the plan, with an optional description. A step whose title changes goes back to pending. | pending, in progress, done, blocked, cancelled |
| **Finding** | Something to fix or answer: a review finding, or outside feedback such as a PR comment. Can point to a file, line and step, and holds a reply thread. | open, blocked, resolved, cancelled |
| **Verification** | A check that was run (tests, lint, a manual check) and its result. Linked to a step, it is that step's evidence; a later run is a new verification. | pass, fail, blocked, cancelled |
| **Record** | Context that is not a task: a *requirement*, *decision*, *note*, *report*, or *deviation* (work done differently from the plan, or work no step covers). | active, cancelled, replaced |
| **Artifact** | A file attached to a finding, verification or record (log, screenshot, video), kept in the binder. | — |

Every item has an author: the agent, a subagent, or you. The Timeline shows all of them in order; the Steps tab shows each step's latest verification and the deviations from the plan.

## Install

```
pi install npm:pi-binder
```

## Use

- Ask the agent to plan or record its work in the binder. It turns the tools on with `binder_enable` (the only tool active by default, so an unused binder costs no prompt text).
- `/binder` opens the viewer: Timeline, Plan, Steps, Findings and Artifacts. The footer shows the keys. The Plan tab shows the plan text, then each step as a heading with its status and full description. Press `e` to edit the plan and its steps yourself, as one Markdown file: the steps follow the plan text, each one starting at a hidden `<!--[ step N ]-->` marker. The agent sees your changes with the next prompt.
- `/binder <search>` opens another binder by repo, branch, PR, title or session id.

### Plan tools

The agent works on the same plan document you edit, with tools named after Pi's built-in ones:

- `binder_write_plan { markdown }` writes a new plan or replaces the whole plan.
- `binder_edit_plan { edits: [{ old_text, new_text }] }` changes part of it with exact replacements, with the rules of Pi's `edit` (each `old_text` found once, no overlaps, all or nothing).
- `binder_read_plan { offset?, limit? }` reads it, paged like `read`. `binder_status` lists the line range of each step, so the agent can read just one step.

**Breaking change:** `binder_set_plan` is now `binder_write_plan`, and it takes the whole plan document in `markdown`; its `steps` input is gone. `binder_get_plan` is now `binder_read_plan`, and it returns the document. The old names have no aliases: update agent files, skills and prompts that name them.

### Subagents

A subagent writes into its root session's binder when it has the binder tools. With [pi-subagents](https://github.com/nicobailon/pi-subagents), list the tools and load the extension in the agent file:

```markdown
---
name: reviewer
tools: read, grep, find, ls, bash, binder_status, binder_read_plan, binder_get, binder_add_findings, binder_update_finding, binder_add_verifications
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
