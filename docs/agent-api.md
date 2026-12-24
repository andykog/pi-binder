# Agent API

Everything the agent sees of pi-binder in Pi. OpenCode has the same tools and rules; what differs is in [opencode.md](opencode.md).

- **Tool declarations:** the description and input schema of each tool. Its guidelines (and `binder_enable`'s snippet) go into the system prompt while the tool is active.
- **Tool results:** a short text for the model. The same data as JSON goes into `structuredContent` (and `details`), for codemode scripts.
- **Messages without a call:** after compaction or resume, after the user edits the plan, and after a run that left items open.

## Turning the tools on

Pi registers only `binder_enable` as active. The `enable` config decides when the others come on (see the README): `"always"` (the default) turns them on at session start, `"auto"` only when the session has a binder, and `"manual"` leaves it to `binder_enable`, which adds them to the active set; they appear on the next model request. Turning them on also takes `binder_enable` out of the active set: it has nothing left to do.

### `binder_enable`

> Turn on the binder tools. They appear on the next model request.

Snippet: Turn on the binder tools when the user or a skill asks to add a plan or work in the binder.

No input. Results (the first sentence is `Binder tools are already enabled.` when they were on):

```
Binder tools enabled. No binder yet; it starts with the first write. If you have a plan, record it with binder_write_plan.
Binder tools enabled. The binder has no plan.
Binder tools enabled. Plan revision 2, steps 1/3 done, 2 findings open. Read binder_status before you continue.
```

`structuredContent`: `{ already_enabled, binder: "none" | "no_plan" | "plan", revision?, steps_done?, steps_total?, findings_open? }`.

## Rules every tool follows

- **The binder** is the root session's: a child session (subagent) writes to its parent's binder. It is created by the first write. A session without a session file (`--no-session`) gets an error from every tool.
- **Write results** hold only what the agent can't know: new ids (one per item, in input order), what to do next, or `Saved.`
- **`author`** (optional on the adds and `binder_update_finding`, where the agent records someone else's input): a string `kind:name` with kind `human`, `agent` or `bot`, e.g. `agent:reviewer`, `human:alice`. Default: the writing agent. `human` alone is the user (`User`); everyone else needs a name. It is stored as `{ kind, name }`.
- **`artifacts`** (on adds and `binder_update_finding`): `[{ path, caption? }]`. The file is **moved** into the binder (copied with `"artifacts": "copy"` in the config). A file tracked by git is rejected in move mode. Each move adds a line to the result:
  ```
  ai-evidence/tui.png moved to ~/.pi/binder/<root>/artifacts/3f2a91c04b1e-tui.png (binder record: read it, keep it unchanged)
  ```
- **`body`** (findings, checks, records) is Markdown: its schema says so in one word, and the viewer renders it.
- **`note`** is needed to `block` or `cancel` (and to `reply` to a finding).
- **`commit`** is the commit the item is about, not the current HEAD (the extension records HEAD by itself).
- **Errors** say what to do next. Examples:
  ```
  no plan yet: call binder_write_plan first
  step 7 is not in the plan (steps: 1–2)
  a note is needed to block a step: say what it waits for
  rec_01MA… is a record: use binder_cancel
  author "agent" needs a name, e.g. "agent:reviewer": only the user ("human") goes without one
  event of 1200 KB is over the 1 MB limit for one event: attach the long text as an artifact (artifacts: [{path, caption}]) and keep the body short.
  ```

### The stale-plan rejection

Another session (a subagent, the parent, or the user in `/binder`) can change the plan while this session works from an older revision. The extension remembers, per session, the last plan revision it saw. A write is rejected **once** when:

- it names a step (a step update, or `step` on a finding, verification or deviation) that a newer revision added or reset;
- it is `binder_write_plan` or `binder_edit_plan`, and the plan has a newer revision.

```
Not saved: the plan changed (revision 4) after you last saw it. If your change still applies, call again and it will be saved.
```

The rejection counts as having seen the plan, so the next call is saved. Reading the plan or the status, writing the plan, and the `binder-status` and `binder-plan-edited` messages also count as having seen it.

## The plan document

The agent reads and writes the plan as one Markdown document, the same file the user edits in `/binder`:

```markdown
# Binder store

Goal: keep the plan outside the context.

<!--[ step 1 ]-->
## Step 1: Store and tools

Append-only events.jsonl.

Done when tests pass.

<!--[ step 2 ]-->
## Step 2: Copy plan
```

- Above the first marker: the plan text, any Markdown (goal, context, decisions). A document without markers is a plan without steps.
- From the first marker to the end: one block per step. The marker holds the step number, the next line is the title, written as `## Step N: Title` (`##` is optional; the viewer puts the number in front of a title that doesn't have it), the rest is the description: the step's detail, any Markdown, headings included.
- A new step gets a number the plan doesn't use. When two steps have the same number, the one with that step's current title keeps it (else the first), and the other gets the next free number; the result says so.
- Step statuses are not in the document. A step keeps its status while it keeps its number and title; a changed title resets it to pending.
- Markers inside code fences are text.

`binder_status` gives each step's line range in this document, so the agent can read one step with `binder_read_plan`.

## Plan and step tools

### `binder_write_plan`

~~~~text
Write or replace the whole plan as one Markdown document: plan text, then step blocks (one of them may be empty). Example:
```markdown
# Title

Goal, context, decisions

<!--[ step 1 ]-->
## Step 1: Implement A

What it covers, when it is done

<!--[ step 2 ]-->
## Step 2: Implement B
```
Keep existing step numbers; give new steps unused ones. Statuses are not in the document.
To continue another session's work, pass copy_from_session_id instead of markdown: it copies that binder's plan and step statuses.
~~~~

Guidelines:
- When you make or get a plan with several steps, save it with binder_write_plan. Resolve each step with binder_update_step when done.

Input: `{ markdown?: string; copy_from_session_id?: string }`, exactly one of them (else `pass exactly one of markdown (the plan document) and copy_from_session_id (to copy another session's plan)`). `copy_from_session_id` is any session of the other binder: a full id or a unique prefix.

```
Plan saved.
Plan saved. Steps 1 and 2 were reset to pending because their titles changed. If a step kept its meaning, restore its status with binder_update_step.
Plan saved. Descriptions removed from steps 2 and 3.
Plan saved. Step number 1 was used twice: "Docs" is now step 5.
```

Writing the plan that is already stored saves nothing and returns `Plan saved.` A document without markers removes all steps. Errors name the line and save nothing:

```
Not saved: line 12: the step has no title; write it on the line after the marker
Not saved: line 3: this code fence is never closed, so the step markers below it would be read as text; close it
```

`structuredContent`: `{ reset: number[], cleared: number[], renumbered: [{ from, to, title }] }` (`cleared`: steps that lost their description).

A copy is stored like a plan write, so a step that keeps its number and title continues and one whose title changed is reset. Then each step gets the source binder's status. The result lists the copied steps with their statuses:

```
1 Step 1: Store and tools · done
2 Step 2: Copy plan · pending
```

`Plan copied. It has no steps.` for a plan without steps. `structuredContent`: `{ steps: [{ n, title, status }] }`.

### `binder_edit_plan`

> Change part of the plan with exact text replacements in the plan document (as binder_read_plan shows it). Each old_text must be unique; edits must not overlap.

All edits are matched against the document before the call.

Input: `{ edits: { old_text: string; new_text: string }[] }`.

```
binder_edit_plan { "edits": [{ "old_text": "## Step 2: Copy plan", "new_text": "## Step 2: Copy the plan by session id\n\n<!--[ step 3 ]-->\n## Step 3: Docs" }] }

Plan saved. Step 2 was reset to pending because its title changed. If a step kept its meaning, restore its status with binder_update_step.
  2 Step 2: Copy the plan by session id · lines 12–13
  3 Step 3: Docs · lines 15–16
```

The result lists the steps the edit added or changed, `Plan text · lines 1–30` when the plan text changed, and `Other steps moved: binder_status lists their new line ranges.` when a step it didn't touch now starts on another line. Errors (nothing is saved):

```
Not saved: old_text is not in the plan document. Copy it exactly from binder_read_plan.
Not saved: edits[1].old_text is in the plan document more than once. Add lines around it to make it unique.
Not saved: edits[0] and edits[2] overlap. Merge them into one edit.
```

Then the parse errors of `binder_write_plan`, with line numbers in the edited document.

`structuredContent`: `{ reset, cleared, renumbered, revision, steps: [{ n, title, start, end }] }`.

### `binder_read_plan`

> Read the current plan document, paged like read.

At most 2000 lines or 50 KB per call. The first line gives the revision and the lines shown. To read one step, pass its line range from `binder_status` as `offset` and `limit`.

Input: `{ offset?: number; limit?: number }` (lines, from 1).

```
binder_read_plan { "offset": 5, "limit": 6 }

revision 2 · lines 5–10 of 16
<!--[ step 1 ]-->
## Step 1: Store and tools

Append-only events.jsonl.

Done when tests pass.
… 6 more lines: binder_read_plan {offset: 11}
```

- An offset past the end returns `revision 2 · line 40 is past the end: the document has 16 lines`, not an error.
- With `offset`, when the plan changed since this session last saw it, the result starts with this line, and the read still works:
  ```
  The plan changed since you last saw it (now revision 3): line ranges may have moved. Read binder_status again for the new ones.
  ```

`structuredContent`: `{ document, revision, range: { start, end }, total_lines, steps: [{ n, title, status, start, end }] }` (`document`: the lines of this page).

### `binder_update_step`

> Change a step's status: start, resolve (done), block, cancel or reopen (to pending).

Guidelines:
- When a step or finding waits on something you can't do or decide, `block` it with a `note` saying what (binder_update_step, binder_update_finding); if it waits for the user, also ask them.

Input: `{ step: number; action: "start" | "resolve" | "block" | "cancel" | "reopen"; note?; commit? }`. Result: `Saved.`; `structuredContent`: `{ id }`.

## Findings, verifications and records

### `binder_add_findings`

> Record review findings and outside feedback (PR comments, ...), in a batch.

Guidelines:
- Record review findings with binder_add_findings as soon as they exist.

Input: `{ findings: Finding[]; author? }`, where a finding has `title?`, `body?` (at least one), `severity?` (any convention, kept as given), `file?`, `line?`, `step?`, `author?`, `source?`, `external_id?`, `url?`, `thread?`, `artifacts?`.

```
fnd_01MA7J7SNY4J3B8QGKK70MZ9HX
fnd_01MA7J7SP0B5H14WE3CBWDFH0T already recorded
```

A finding with `source` needs an author with a name: `a finding with source "github" is feedback from outside: set author to the one who wrote it, with a name (for example "human:alice")`. `structuredContent`: `{ ids, recorded, edited, artifacts }`.

### `binder_update_finding`

> Change a finding. reply: adds to its thread; resolve: fixed; cancel: won't fix, invalid or duplicate.

Guidelines:
- Close every finding with binder_update_finding: resolve, or cancel with a note saying why.

Input: `{ id; action: "block" | "reply" | "resolve" | "cancel" | "reopen"; note?; commit?; author?; artifacts? }`. Result: `Saved.`; `structuredContent`: `{ id, artifacts }`.

### `binder_add_verifications`

> Record checks run (tests, lint, manual) and their results, in a batch. A re-run is a new verification.

Guidelines:
- Record checks you ran with binder_add_verifications as soon as they finish. Attach the evidence files you make (logs, screenshots, videos) as `artifacts`.

A step shows its latest verification.

Input: `{ verifications: { title; result: "pass" | "fail" | "blocked"; body?; step?; commit?; artifacts? }[]; author? }`. Result: one `ver_…` id per line; `structuredContent`: `{ ids, artifacts }`.

### `binder_add_records`

> Record requirements, decisions, notes, deviations and PRs, in a batch. A deviation: a step done differently, or work no step covers; say planned, done, why. A pr: the pull or merge request you opened, with url.

Guidelines:
- Record requirements the user states, decisions worth keeping, deviations from the plan, and the PR you open with binder_add_records when they happen.

Input: `{ records: { type: "requirement" | "decision" | "note" | "deviation" | "pr"; title?; body?; url? (pr only, and required there: an http(s) URL); step? (deviation only); replaces?; cites?; artifacts? }[]; author? }`. A `pr` needs no title or body. The binder's PR is its latest active `pr` record, on any platform; the number comes from `/pull/N`, `/merge_requests/N` or `/pull-requests/N`. `replaces` marks the record it corrects as replaced; `cites` holds event ids or `session:<session-id>#<entry-id>`. Result: one `rec_…` id per line.

### `binder_cancel`

> Cancel a verification whose result was wrong, or a record that no longer holds.

Input: `{ id: string; note: string }` (a `ver_…` or `rec_…` id). Result: `Saved.`; `structuredContent`: `{ id }`. Other ids get an error that names the right tool.

## Read tools

### `binder_status`

> Bounded summary of the binder with item ids: plan, step statuses and line ranges, open findings, failed checks, deviations, requirements, decisions, branch, PR. Read it before you continue work in a session that has a binder.

Guidelines:
- The binder tools keep the engineering story of this work for the user, reviewers and later sessions, who may see only the binder. Record as things happen: why, not what. Skip routine actions.

```
Plan: Binder store · revision 2 · 1/3 steps done
  1 Step 1: Store and tools · done · lines 5–10
  2 Step 2: Copy the plan by session id · pending · lines 12–13
  3 Step 3: Docs · pending · lines 15–16
Open findings (2):
  fnd_01MA7J7SNY4J3B8QGKK70MZ9HX Race in manifest create · P1 · step 1
  fnd_01MA7J7SP0B5H14WE3CBWDFH0T Why not a lock file?
Deviations from the plan: 2:
  plan revision 2 changed after work began (↻2 +3)
  rec_01MA7J7SPAJ6HHT944V8DPNYRK Pi's diff helpers instead of jsdiff
Branch: feat/store · PR: https://github.com/a/b/pull/7
```

It stays bounded: over 30 steps only the open ones are listed, then up to 20 findings, failed verifications, requirements and decisions each (`… and 5 more`), and the last 3 deviations. Without a binder: `No binder yet: it starts with the first write. No plan.` The same text is the `binder-status` message.

### `binder_get`

> Read one binder item in full: text, state, updates, artifacts. With id "report": the whole binder as one Markdown report, without the plan text. Not capped: it can be 20–50 KB.

Input: `{ id: string }`: an item id, or `report`. An item:

```
fnd_01MA7J7SNY4J3B8QGKK70MZ9HX finding · open
Title: Race in manifest create
By reviewer, 2026-12-19 16:30
severity: P1 · file: src/store.ts · line: 42 · step: 1

Two sessions can create it at once.

Updates:
- 2026-12-19 16:30 reply · main: Looking at it
```

The report starts with `# Binder report: <title>`, then `## Steps (plan revision N)`, `## Deviations from the plan`, `## Findings`, `## Verifications`, the records, `## Artifacts` and `## Links`.

## Messages without a call

The extension sends these as custom messages (`display: true`). `nextTurn` messages go with the user's next prompt and never start a turn.

| Message | When | Delivery |
|---|---|---|
| `binder-status` | after compaction, when the binder exists | `steer` when the turn is retried, else `nextTurn` |
| `binder-status` | on resume (`/resume`, `pi -c`, `pi --session`) of a session with messages and a binder | `nextTurn` |
| `binder-plan-edited` | the user saved a plan edit in `/binder`, or reset the plan to an earlier revision (then the first line is `The user reset the plan to revision N.`) | `nextTurn` |
| `binder-open-items` | a run wrote to the binder and left steps in progress or findings open (only with `openItemsNudge: true`; off by default) | `nextTurn` |

`binder-status` is the `binder_status` text, built when it is sent. Several compactions and resumes before the next prompt send one message.

`binder-plan-edited` (the diff is cut above about 4 KB and replaced by `The diff is too large to show here: read the plan with binder_read_plan.`):

```
The user edited the plan.
Diff:
 1 # P
 2 
-3 old
+3 new
Steps: 1 Step 1: Store and tools · done  2 Step 2: Copy the plan by session id · pending  3 Step 3: Docs · pending
Step 2 was reset to pending because the user changed its title.
If the steps no longer match the plan, change them with binder_edit_plan.
Check whether any step status is now wrong and fix it with binder_update_step.
If you keep a copy of the plan in a file, update it.
```

`binder-open-items` (blocked steps and findings are left out; at most 20 items):

```
Binder items still open: step 3 in progress; fnd_01JA… Race in manifest create (open).
Close them with binder_update_step, or binder_update_finding, or say why they stay open.
```

**Child sessions without the tools.** A subagent whose runner did not give it the binder tools gets one line in its system prompt guidelines, so its parent can record what it found:

```
Put your findings in your final answer.
```
