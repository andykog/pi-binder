# How pi-binder works

A binder is an append-only log of events per **root session**. Everything the tools and the viewer show is computed from that log when it is read. What the agent sees is in [agent-api.md](agent-api.md); the viewer is in [viewer.md](viewer.md). This page is about Pi; what differs in OpenCode is in [opencode.md](opencode.md).

## Sessions and binders

A session belongs to the binder of its root session (`src/sessions.ts`, `resolveSession`). For a session S whose header has `parentSession` P:

- S is a **child** of P when S's file is inside P's folder (`dirname(P)/basename(P, ".jsonl")/`, at any depth). pi-subagents stores children there. The root is then P's root.
- Otherwise S is a **root**: a fork, a clone, or a session started with a parent. It gets its own binder, whose manifest records `forked_from` (the root that P resolves to). P may be a temp copy, so the parent is looked up by the id in P's header, not by its path.

A session without a session file (`--no-session`) has no binder. Binder ids are root session ids; there is no other id.

The writing session is recorded on every event (`session`, `recorded_by`). Its name is the Pi session name, else `main` for the root and `subagent:<4 chars>` for a child. Each session's first write adds a `meta` event `session` with its file, so the viewer can find its messages.

## Storage

`<storageDir>/<root-session-id>/` (default `~/.pi/binder`, mode `0700`), created by the first write (`src/store.ts`):

- `events.jsonl`: the only source of truth. One JSON event per line, all text inline. Nothing is edited or deleted: a change is a new event.
- `manifest.json`: written once with an exclusive create. Facts that never change: `schema`, `root_session_id`, `root_session_file` (Pi) or `host: "opencode"`, `cwd` (finding paths are relative to it), `repo_name`, `repo_remote`, `started_at`, `forked_from`.
- `artifacts/<sha256-12>-<name>`: attached files, moved or copied in. The same content is stored once.

`<storageDir>/.trash/` holds the binder folders that `x` in the binder list moved there because the OS trash did not work (`<root-session-id>`, or `<root-session-id>-<ms>` when that name is taken). The list skips it.

**Writes** are one `appendFileSync` of whole lines, with no locks. Order is **file order**, not id or time order, because two sessions can race between making an event and appending it. Readers skip lines that don't parse (a torn last line) and cache the parsed file by modification time and size (for the 20 binders read most recently). One event is at most 1 MB.

## Events

Every event has:

| Field | Value |
|---|---|
| `id` | a ULID with a type prefix: `pln_` plan, `fnd_` finding, `ver_` verification, `rec_` record, `upd_` update, `met_` meta |
| `type` | `plan`, `finding`, `verification`, `requirement`, `decision`, `note`, `deviation`, `pr`, `update` or `meta` |
| `ts` | ISO time, for display |
| `session`, `entry` | the writing session and its leaf entry at write time (used to place telemetry and to spot events on an abandoned `/tree` branch) |
| `head`, `dirty` | git HEAD at write time; `dirty: true` when the tree has changes (left out when clean or when `git status` takes over 300 ms) |
| `recorded_by` | `{ name, model }` of the writing session |
| `author` | who raised the item: the caller's `author`, or the writer |

The rest is the tool input. Special cases:

- `plan`: `markdown` (the plan text) and `steps: [{ n, title, description? }]`, both stored in full in every revision, plus `reset: number[]` (the steps this revision reset) and, for a copy, `copied_from`. Revision numbers are not stored: plan events in file order are revisions 1, 2, 3…
- `update`: a change to another item: `about` (an event id) or `step`, `action`, optional `note` and `commit`.
- `pr`: a record with `url`. The binder's PR is the latest active one (`currentPr` in `src/derive.ts`).
- `meta`: `key` and `value`; the latest per key wins. Keys: `branch` (written by the extension when the branch changes), `session`. Older versions also wrote `pr`, `title`, `related` and `copied_from`; `pr` is still read when no `pr` record is active. The binder's title is the plan's first heading.

## Derived state

`derive(events)` (`src/derive.ts`) builds the state every time the file changes. An item's state is set by its latest state-changing update; `reply` only adds to the thread.

| Item | Starts as | Actions → state |
|---|---|---|
| Step | `pending` | `start` → `in_progress`, `resolve` → `done`, `block` → `blocked`, `cancel` → `cancelled`, `reopen` → `pending` |
| Finding | `open` | `block` → `blocked`, `resolve` → `resolved`, `cancel` → `cancelled`, `reopen` → `open`, `reply` → no change |
| Verification | its `result` | `cancel` → `cancelled` |
| Record | `active` | `cancel` → `cancelled`; a newer record with `replaces` → `replaced` |

Also derived:

- **Finding versions:** findings with the same `source` + `external_id` are one finding. Adding one with a new body stores a new version and marks it `edited`.
- **Deviations from the plan:** plan revisions written after any step left `pending`, cancelled steps, and active `deviation` records.
- **A step's verification:** its latest verification that is not cancelled.

## Plan revisions and steps

Each `plan` event is a revision; the latest is the current plan. Step updates are separate events, so a status change never makes a revision.

Steps across revisions (`src/derive.ts`, `src/plan.ts` `setPlan`):

- A step **continues** while it keeps its number and title (compared without case and repeated whitespace). It keeps its status and history. A changed description doesn't matter.
- A revision **resets** a step whose title changed, and **starts** a step whose number is new. A started step is `pending`, and its history begins there: events written earlier stay with the old step (the viewer shows them under Earlier steps).
- An event that names step N belongs to the step N that was current when it was written.

Every plan write goes through `setPlan`. It refuses an empty plan, does nothing when nothing changed, computes `reset` and `cleared`, and appends the revision. The agent's `binder_write_plan` and `binder_edit_plan` and the user's edit in `/binder` all reach it through `storeParsedPlan`, which also keeps the previous revision's final newline on changed plan text.

`binder_write_plan` with `copy_from_session_id` writes another binder's current revision through `setPlan` like any plan write (so a step that keeps its number and title continues, and the stale-plan check applies), with `copied_from`; the revision is written even when nothing changed, to keep the link. Then each step whose status here differs from the source's gets one update with the source status (`reopen` for pending). The source binder is never written.

### The last seen revision

`SeenRevisions` (`src/plan.ts`, in memory) holds, per session, the last plan revision the session saw. It is set at `session_start`, and moves to the current revision on every plan write, `binder_read_plan`, `binder_status`, the `binder-status` message, the `binder-plan-edited` message (when it goes out with the next prompt), and the rejection itself.

A write is rejected once when it names a step started by a newer revision (`requireStep`), or when it is a plan write and the plan has a newer revision (`setPlan`). The user's edit in `/binder` skips the check. A session that was never started (no entry) is never rejected.

## The plan document

`src/plan-doc.ts` turns a revision into one Markdown document and back. The agent tools, the viewer's editor and the plan-edit diffs all use it.

- `toDoc(markdown, steps)` / `layoutDoc(...)`: the plan text, then each step as `<!--[ step N ]-->`, `## Title`, blank line, description, with blocks separated by one blank line. `layoutDoc` also returns the line range of the plan text and of each step block (marker to last line); `binder_status`, `binder_read_plan` and `binder_edit_plan` report those ranges.
- `fromDoc(text, current)` reads it back:
  - Lines inside code fences are text, so markers in fences don't count. A section that leaves a fence open is closed when written, so it can't hide the markers below it; a document whose fence is never closed, with markers below it, is an error.
  - Above the first marker is the plan text; without markers the plan has no steps. A step starts at a marker; its title is the next non-empty line without leading `#`s; the rest, up to the next marker, is the description.
  - A number used by several steps stays with the one that has the current title of that step (else the first); the others get the next number after every number in the document and in `current`, and `renumbered` lists them for the result.
  - Text that did not change keeps its exact stored form, so reading back an unchanged document is no change.
  - Errors name the line: a marker without a title, a fence that is never closed above a marker.

`binder_edit_plan` applies exact replacements to `toDoc` of the current revision (the rules of Pi's `edit` tool, in `applyEdits`), then parses the result as above.

## Hooks

`src/hooks.ts` registers:

- `session_start`: turns the tools on (see `enable` in [agent-api.md](agent-api.md#turning-the-tools-on)), marks the plan as seen, and on a resume of a session with messages queues a `binder-status` message for the next prompt.
- `session_compact`: when the binder exists, sends `binder-status` as a steer if the turn is retried, else queues it for the next prompt.
- `before_agent_start`: adds the child line to the guidelines of a child without the tools, delivers the queued `binder-status`, and marks the plan seen when a `binder-plan-edited` message goes out.
- `agent_settled`: when the session wrote to the binder during the run and steps are in progress or findings open, sends `binder-open-items` with the next prompt.
- The footer status (`src/tui/status.ts`): `session_start`, `agent_settled`, `tool_execution_end` of a binder tool, and closing `/binder` set Pi's footer status `binder` to the binder as it is now (`ctx.ui.setStatus`), or clear it when there is no binder yet or `footerStatus` is false. `agent_settled` picks up what child sessions wrote during the run.

The tools resolve the binder on every call from the calling session (`openCall` in `src/tools/context.ts`), so one Pi process serves the root and its in-process children. Every write marks the session as having written, for `agent_settled`.

## Config

`~/.pi/agent/pi-binder.json` (under `PI_CODING_AGENT_DIR` when set), read on every use and cached by modification time (`src/config.ts`). Keys: `editor`, `enable`, `openItemsNudge`, `footerStatus`, `storageDir`, `artifacts`, `shortcut`, `opencodeShortcut`, `defaultTab`; see the README. A bad file shows a warning once per session, and the defaults are used.

## Code map

| Path | What |
|---|---|
| `src/index.ts` | Pi's entry point: registers the tools, hooks and `/binder` |
| `src/pi/` | the tools as Pi tools: how Pi runs them and shows them in the chat |
| `src/opencode/` | the OpenCode plugin: `index.ts` (server part), `tui.tsx` (terminal part) and its viewer |
| `gui/` | the panel for OpenCode's desktop app, and `rows.ts`, which the terminal viewer uses too |
| `src/sessions.ts` | root resolution, session lookup by id or prefix |
| `src/session-read.ts` | reads session files for the viewer: user messages, telemetry, the active path |
| `src/store.ts` | ids, appends, manifest, artifacts, git facts |
| `src/derive.ts` | derived state from events |
| `src/plan.ts` | plan writes, edits, reads, copy, step updates, the last seen revision |
| `src/plan-doc.ts` | the plan document: `toDoc`, `layoutDoc`, `fromDoc` |
| `src/hooks.ts` | auto-enable and the messages to the agent |
| `src/config.ts` | the config file and the editor command |
| `src/diff.ts` | the line diff of two plans |
| `src/tools/` | one file per kind of tool, plus validation, formatting, status and report |
| `src/view/` | what both viewers use and draws nothing: loading binders, labels and colors, plan edits, opening files |
| `src/tui/` | Pi's `/binder` viewer |

Only `src/index.ts`, `src/hooks.ts`, `src/pi/` and `src/tui/` may import Pi at run time: OpenCode loads the rest, and has no Pi packages. Types are fine anywhere. Files in `gui/` import nothing from outside of `gui/`: the desktop app loads only that folder.
