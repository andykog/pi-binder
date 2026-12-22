# pi-binder

![pi-binder](https://raw.githubusercontent.com/andykog/pi-binder/main/docs/images/banner.jpg)

A [Pi](https://pi.dev) extension that gives each agent session a **binder**: one place where the plan, review findings, checks, decisions and evidence of the work are kept.

It does two things:

- **Shared memory for the agent.** The plan, its steps, open findings and decisions live outside the context window. They survive compaction and resume, and subagents can read and write the same binder as their parent.
- **An audit trail you can read.** Open `/binder` to see what was done, what reviewers found and how it was fixed, which checks passed, which decisions were made, and the evidence (logs, screenshots, videos) attached to each item.

## Why

In a long session, the work gets lost in the chat: a plan, then follow-ups, rounds of review, fixes, checks that pass or fail, decisions made along the way. Plans end up as stray files in different worktrees, and review findings scroll out of view.

The binder keeps all of it in one structured place per session, outside the repo and the context window, so you and the agent (and its subagents) read the same up-to-date picture.

## Install

```
pi install npm:pi-binder
```

## What's in a binder

| Item | What it is | States |
|---|---|---|
| **Plan** | One Markdown document: free plan text, then numbered steps. Every change is a new revision. | — |
| **Step** | One numbered task of the plan, with an optional description. A step whose title changes goes back to pending. | pending, in progress, done, blocked, cancelled |
| **Finding** | Something to fix or answer: a review finding, or outside feedback such as a PR comment. Can point to a file, line and step, and holds a reply thread. | open, blocked, resolved, cancelled |
| **Verification** | A check that was run (tests, lint, a manual check) and its result. Linked to a step, it is that step's evidence; a later run is a new verification. | pass, fail, blocked, cancelled |
| **Record** | Context that is not a task: a *requirement*, *decision*, *note*, *deviation* (work done differently from the plan, or work no step covers), or *pr* (the pull or merge request the agent opened). | active, cancelled, replaced |
| **Artifact** | A file attached to a finding, verification or record (log, screenshot, video), kept in the binder. | — |

Every item has an author: the agent, a subagent, or you. The Timeline shows all of them in order; the Steps tab shows each step's latest verification and marks the steps that deviated from the plan.

##### Timeline

![Timeline](https://raw.githubusercontent.com/andykog/pi-binder/main/docs/images/timeline.png)

##### Plan

![Plan](https://raw.githubusercontent.com/andykog/pi-binder/main/docs/images/plan.png)

##### Steps

![Steps](https://raw.githubusercontent.com/andykog/pi-binder/main/docs/images/steps.png)

## Use

- Ask the agent to plan or record its work in the binder. The binder tools are on in every session by default. With `"enable": "auto"` or `"manual"`, only `binder_enable` is on until it is needed, so an unused binder costs no prompt text.
- `/binder` (or `ctrl+alt+b`) opens the viewer: Timeline, Plan, Steps, Findings, Records and Artifacts. The footer shows the keys. The Plan tab shows the plan text, then each step with its status and full description; each collapses with `Space`.
- `/binder <search>` opens another binder by repo, branch, PR, title or session id.
- Pi's footer shows the session's binder at a glance, with the glyphs of the binder list: `◐ 3/5 !2 ✗1 #36` (steps done, open findings, failed checks, PR). `"footerStatus": false` turns it off.
- In the chat, each binder tool call is one line (`binder update step step 3 → resolve`) with a short result; expanding it (`ctrl+o`) adds bodies, notes, authors and links. `binder_write_plan` and `binder_edit_plan` show the diff of the plan, like `edit`; an edit's diff is never collapsed. With [pi-tidy](https://www.npmjs.com/package/pi-tidy), add `binder_edit_plan` and `binder_write_plan` to `tidy.alwaysShowTools` to keep the diff out of the folded tool group.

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

Optional `~/.pi/agent/pi-binder.json` (plain JSON: leave out the comments). Every key is optional; all values but `editor` are the defaults:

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
  // The tab a binder opens on the first time: "timeline" (default), "plan", "steps", "findings", "records" or "artifacts".
  "defaultTab": "timeline"
}
```

Binders are plain files (`events.jsonl`, `manifest.json`, `artifacts/`). Nothing is deleted automatically. In the binder list (`/binder`, then `l`), `x` moves a binder to the OS trash (or `<storageDir>/.trash/` where there is none) and `X` deletes it for good, both after you confirm.

## How it works

- [What the agent sees](https://github.com/andykog/pi-binder/blob/main/docs/agent-api.md)
- [How the binder works](https://github.com/andykog/pi-binder/blob/main/docs/architecture.md)
- [The /binder viewer](https://github.com/andykog/pi-binder/blob/main/docs/viewer.md)
