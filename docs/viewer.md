# The `/binder` viewer

`/binder` opens a focused overlay of about 90% of the terminal (`src/tui/`). It reads only: the one thing it writes is the plan, when you edit it. It refreshes when `events.jsonl` changes. Without a UI (print or RPC mode) it prints the `binder_status` text instead.

What opens:

- `/binder`, or the `shortcut` key from the config (`ctrl+alt+b` by default): the current session's binder. When the session has no binder yet, the binder list, with a line that says so.
- `/binder <search>`: the binder whose session id, repo, branch, PR or title matches, or the list filtered by the search when more than one does.

A binder opens on the tab you were last on in it. The first time, it opens on the `defaultTab` from the config (`timeline` by default). The last tabs are kept in memory only: Pi forgets them when it restarts, and on `/reload`, `/new`, `/resume` and `/fork`. A link to another binder always opens its Timeline.

## Screens

**Binder list** (`l` from any tab): the current binder first, then the others newest first, with date, repo, status, title and PR. The status shows, in aligned slots: `▤` when the binder has a plan (`·` when not); the steps as one icon and `done/total`, left blank when the plan has no steps (`⊘` when a step is blocked, else `✓` when all are done or cancelled, else `◐` once one started, else `○`); `!N` open or blocked findings; `✗N` failed checks not passed since; `≡N` records that are not cancelled or replaced. `/` filters the list by repo, branch, PR or title (`Enter` keeps the filter, `Esc` clears it). `Enter` opens a binder. `y` copies the root session id of the binder on the selected row. `Space` selects or unselects a binder (`✓`). `x` moves the binders with `✓`, or else the binder on the selected row, to the OS trash after you confirm: Apple's `/usr/bin/trash` (macOS 15 and later), `gio trash` on Linux, the Recycle Bin on Windows. Where that does not work (an older macOS, no GLib), they go to `<storageDir>/.trash/` instead. To restore one, move its folder (named by the root session id) back to the storage dir. `X` deletes them for good, also after you confirm; it is not in the footer. The current session's binder can be removed too: the first dialog marks it `(current session)`, and a second dialog asks again and says that the agent's next write starts a new, empty binder. A no there keeps all the binders. Removing needs a Pi session for the dialog. `Esc` clears the filter, then unselects all, then goes back to the binder you came from, or closes the overlay.

**A binder**, with six tabs (`1`–`6`, or `Tab` / `Shift+Tab`):

| Tab | Shows |
|---|---|
| **Timeline** | every event, oldest first, with the user's messages from the session files merged in. Updates are entries of their own ("Step 1 done", "Resolved finding: …"). Artifacts are rows under their event. A row starts each day. `t` shows telemetry: tool calls and messages from the session files, under the event they came after. |
| **Plan** | the current revision: the plan text under the plan title (its first heading), rendered as Markdown, then one row per step with its status, block or cancel note and full description. A step's title is shown as written when it has its number in it (`Step 1: Store`), else as `1 Store`. Each starts open and collapses with `Space`. `d` opens **Plan edits**: the revision's author, time and step changes, and the diff of the plan documents against the revision before; `⇄ during implementation` marks a revision made after a step had left `pending`. `-` / `=` go to an older / newer revision; `r` resets the plan to the revision on show (see Editing the plan). |
| **Steps** | the steps of the current revision with status, commit and latest verification. Open a step for its description and its history since the revision that started it. `⇄ 2` at the right marks a step with (two) active deviation records; they are in its history. Below: **Earlier steps**, the steps a revision reset or removed, with their old history. |
| **Findings** | findings with their threads. Outside comments (with `source`) are labeled "Comment" and grouped by thread. By default only `open` and `blocked` are shown. |
| **Records** | requirements, decisions, deviations, notes and PRs, each type under its heading. By default only `active` ones are shown; a replaced one links to the record that replaced it. |
| **Artifacts** | attached files with caption, size and their event. Images preview inline in terminals that support it; text files show their first lines. |

The tab labels show counts: steps done and in total, findings that are open or blocked, active records, artifacts. The current tab is bold. A tab with nothing in it is dimmed and stays in its place. In a narrow terminal the labels move closer together, then only the current tab shows its count.

## Rows

Every list has one selected row (`▌`). The footer shows only the keys that work on it.

- A row with more to show (body, links, artifacts, thread, history) starts collapsed (`▸`); `Space` or `Enter` opens it in place (`▾`).
- An open entry shows its Markdown body (about 12 lines, then a `▸ N more lines` row), a meta line (time, author, badges, short `head`, `+` when the tree was dirty), its links, its updates and its artifacts.
- Links are `→` rows: `→ src/store.ts:42` opens the editor, `→ step 2` goes to the step, `→ finding: …` to the entry, `→ prompted by User: "…"` to the user message before the event, `→ plan edits, revision 3` to that diff, and `copied_from` / `forked_from` to the other binder. `Enter` follows a link; `←` goes back and `→` forward again.
- The author is left out for the root agent. Severity is shown as written, colored when it is a known level (`P0`–`P4`, `critical`, `major`, `nit`, …).
- An event made on an abandoned `/tree` branch is dimmed and marked `off-branch`; it still counts.

## Keys

| Key | Does |
|---|---|
| `↑` `↓` | move the selection (scroll in Plan edits) |
| `[` `]` | previous / next row at the same level |
| `p` | the parent item of a row inside an open item |
| `Space` / `Enter` | open or collapse; `Enter` also follows a link or shows all lines |
| `←` `→` | back / forward after following a link |
| `/` | search the tab's text: only the rows with every word stay. On the Plan tab it marks the phrase in the text instead (see below) |
| `n` `N` | next / previous match on the Plan tab |
| `f` | filter mode: `t` type, `a` author, `s` state, `c` clear, `Esc` done |
| `e` | open in the editor (see below) |
| `o` `r` `y` | open a file with the OS opener, reveal it in the file manager, copy its path (`r` in Plan edits: reset the plan to that revision) |
| `t` | telemetry on the Timeline |
| `l` | the binder list |
| `R` | read the plan file again (see Editing the plan) |
| `ctrl+f` / `ctrl+b`, `ctrl+d` / `ctrl+u`, `g` / `G` | page, half page, top / bottom (also Pi's own scroll keybindings) |
| `Esc`, `q` | close Plan edits, clear a filter or search, or close the overlay (while you type a search, `q` is a letter); `q` is not in the footer |

**Searching the plan.** `/` on the Plan tab marks every match and goes to the first one from where you are. The bar shows its number and the total (`2/7`). Case is ignored, and a phrase is found when it wraps to the next line. A collapsed step with a match opens. `↑` / `↓` go to the previous / next match while you type. `Enter` keeps the marks: then `n` / `N` move between the matches, and `Esc` removes the marks. `Esc` while you type goes back to where you were. Plan edits has no search.

When the content is taller than the view, a thick part of the right border (`┃`) shows where you are in it.

In fullscreen mode the mouse works too: the wheel scrolls, and a click on a tab, a footer hint or a row does what its key does.

## The editor (`e`)

| Selected | Opens |
|---|---|
| a finding with a file, or a `→ file:line` link | that file at the line (relative to the manifest's `cwd`) |
| an artifact | the artifact file |
| the Plan or Steps tab | the plan document, to edit (below) |
| Plan edits | the diff |
| any other entry | its body |

Bodies, diffs and another binder's plan are written to read-only temp files under `<tmpdir>/pi-binder-<uid>/<root-session-id>/`; the status line says changes don't change the binder. The command comes from the config's `editor` (`{file}` and `{line}` are filled in), else Pi's `externalEditor` setting, `$VISUAL`, `$EDITOR`, then the platform default. The viewer stops the TUI while the editor runs and starts it again after.

## Editing the plan

`e` on the Plan or Steps tab of the current session's binder writes the current revision as a plan document (format in [agent-api.md](agent-api.md#the-plan-document)) to `plan.md` in the temp folder, and opens it. You change the text and the steps (titles, descriptions, order, new and removed steps) in one file; statuses stay out of it.

When the editor exits, the viewer reads the file:

- **No change:** nothing is saved. A GUI editor that returns at once (no `--wait`) gets the note: save, then press `R` to read the file again.
- **It can't be read:** `Not saved: line 12: …`. The file is kept: fix it and press `R`.
- **The plan changed while you edited** (a newer revision; status updates don't count): a dialog asks whether to save yours as the next revision anyway. On no, the file is kept.
- **Otherwise** it is saved as a new revision by `User`, through the same path as the agent's plan tools: continuing steps keep their status, a changed title resets the step, and a step number used twice gets a free number (the status line says which). The stale-plan check is not applied to your edit.

The agent is told with your next prompt by a `binder-plan-edited` message: the diff, the steps with their statuses, the reset steps, and what to check ([agent-api.md](agent-api.md#messages-without-a-call)). Until that message goes out, the agent's own plan write is rejected once.

The plan of another binder, or of a session that can't write its binder right now, opens as a read-only copy, and the status line says why.

**Resetting to a revision.** `r` in Plan edits, on a revision before the current one, asks for a confirmation, then saves that revision's text and steps as a new revision by `User`, through the same path as an edit: continuing steps keep their status, a step whose title differs is reset, a step that comes back starts fresh. The agent gets a `binder-plan-edited` message that starts with `The user reset the plan to revision N.` Only the current session's own plan can be reset.
