import { join } from "node:path";
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { TRASH_DIR, binderDir, deleteBinder, trashBinder } from "../store.ts";
import { incomingLinks, listBinders, matchBinders } from "./model.ts";
import type { BinderSummary } from "./model.ts";
import { RowTree } from "./rows.ts";
import type { Node } from "./rows.ts";
import { padLines } from "./screen.ts";
import type { Hint, Screen, ScreenDeps } from "./screen.ts";
import { STATUS } from "./steps.ts";
import { dim, oneLine, printable } from "./style.ts";
import { Viewport } from "./viewport.ts";

export interface ListOptions {
  /** A line above the list, for example "This session has no binder yet." */
  notice?: string | undefined;
  /** The search text to start with. */
  query?: string | undefined;
  /** The current session's binder: listed first. */
  currentRootId?: string | undefined;
  /** Whether `Esc` goes back to a binder (otherwise it closes the overlay). */
  hasBack: () => boolean;
  /** A yes/no dialog. Without it (no Pi session) nothing can be removed. */
  confirm?: ((title: string, message: string) => Promise<boolean>) | undefined;
  /** Binders that were moved to the trash or deleted: the viewer forgets their screens. */
  onRemoved?: ((rootIds: string[]) => void) | undefined;
}

/** How many binders the confirm dialog names; the rest are a count. */
const NAMED_IN_DIALOG = 10;
const CURRENT_BINDER_WARNING =
  "The running session's binder loses its history, and the agent's next write starts over with an empty binder.";

interface Columns {
  date: number;
  repo: number;
  /** The width of each status slot; 0 for a slot no binder in the list fills. */
  slots: number[];
  status: number;
  title: number;
  pr: number;
}

interface Slot {
  text: string;
  color: ThemeColor;
}

/** The status slots of a binder: plan, steps, open findings, failed checks, records. An empty text leaves a slot blank. */
function statusSlots(b: BinderSummary): Slot[] {
  // `◐` (partly done) instead of the Steps tab's `●`: the icon sums up the plan, not one step.
  const step = b.stepsState && (b.stepsState === "in_progress" ? { ...STATUS.in_progress, icon: "◐" } : STATUS[b.stepsState]);
  return [
    b.hasPlan ? { text: "▤", color: "mdHeading" } : { text: "·", color: "dim" },
    step ? { text: `${step.icon} ${b.stepsDone}/${b.stepsTotal}`, color: step.color } : { text: "", color: "dim" },
    { text: b.openFindings > 0 ? `!${b.openFindings}` : "", color: "warning" },
    { text: b.failedChecks > 0 ? `✗${b.failedChecks}` : "", color: "error" },
    { text: b.records > 0 ? `≡${b.records}` : "", color: "dim" },
  ];
}

const STATUS_HEADER = "STATUS";

const cell = (text: string, width: number): string => truncateToWidth(text, width, "…", true);

/**
 * The binder list: date, repo, status (plan, steps, open findings, failed checks, records), title, PR. `/` filters it, `Space` selects binders (`✓`), `x` moves
 * them (or the binder on the selected row) to the OS trash (else to `<storageDir>/.trash`), `X` deletes them for good, `y` copies the selected binder's session id.
 */
export class ListScreen implements Screen {
  query: string;
  /** `search`: typing the filter (`/`). */
  private mode: "normal" | "search" = "normal";
  /** The root ids of the binders selected with `Space` ("select" on screen; `selected()` is the row under the cursor). */
  private readonly marked = new Set<string>();
  private all: BinderSummary[] = [];
  private built = false;
  private readonly tree: RowTree;
  private readonly viewport: Viewport;

  constructor(
    private readonly deps: ScreenDeps,
    private readonly options: ListOptions,
  ) {
    this.query = options.query ?? "";
    this.tree = new RowTree({ palette: deps.palette, markdown: deps.markdown }, "first");
    this.viewport = new Viewport(deps.requestRender);
    this.refresh();
  }

  refresh(): boolean {
    const next = listBinders(this.deps.storageDir(), this.options.currentRootId);
    // `listBinders` returns the same summary objects until a binder's files change.
    const same = next.length === this.all.length && next.every((b, i) => b === this.all[i]);
    if (same && this.built) return false;
    this.all = next;
    for (const id of this.marked) if (!next.some((b) => b.rootId === id)) this.marked.delete(id);
    this.rebuild();
    this.built = true;
    return !same;
  }

  invalidate(): void {
    this.rebuild();
  }

  private matches(): BinderSummary[] {
    return matchBinders(this.all, this.query);
  }

  /** The selected binder's root session id. */
  selected(): string | undefined {
    const row = this.tree.selectedRow();
    return row?.node?.kind === "binder" ? row.node.key : undefined;
  }

  private rebuild(): void {
    const p = this.deps.palette;
    const list = this.matches();
    const nodes: Node[] = [];
    if (this.options.notice) nodes.push({ key: "notice", kind: "info", title: p.fg("warning", this.options.notice) });
    if (list.length === 0) {
      const text = this.all.length === 0 ? "No binders yet." : `No binder matches "${this.query}".`;
      nodes.push({ key: "empty", kind: "info", title: dim(p, text) });
      this.tree.setNodes(nodes);
      return;
    }
    const layout = new Map<number, Columns>();
    const columns = (w: number) => {
      let c = layout.get(w);
      if (!c) layout.set(w, (c = this.columns(list, w)));
      return c;
    };
    nodes.push({
      key: "header",
      kind: "info",
      title: "",
      render: (w) => dim(p, this.row(columns(w), { date: "DATE", repo: "REPO", status: STATUS_HEADER, title: "TITLE", pr: "PR" }, "  ")),
    });
    for (const b of list) {
      nodes.push({
        key: b.rootId,
        kind: "binder",
        title: b.title ?? "",
        render: (w) =>
          this.row(
            columns(w),
            {
              date: this.deps.clock.day(b.startedAt),
              repo: b.repo,
              status: this.status(columns(w), b),
              title: b.title ?? "",
              pr: b.prNumber !== undefined ? `#${b.prNumber}` : "",
            },
            b.rootId === this.options.currentRootId ? p.fg("accent", "● ") : this.marked.has(b.rootId) ? p.fg("accent", "✓ ") : "  ",
            b,
          ),
      });
    }
    this.tree.setNodes(nodes);
  }

  private columns(list: readonly BinderSummary[], w: number): Columns {
    const narrow = w < 100;
    const longest = (pick: (b: BinderSummary) => string) => Math.max(0, ...list.map((b) => visibleWidth(pick(b))));
    const date = 10;
    const pr = 6;
    const repo = Math.max(4, Math.min(longest((b) => b.repo), narrow ? 12 : 18));
    const all = list.map(statusSlots);
    const slots = all[0]!.map((_, i) => Math.max(0, ...all.map((s) => visibleWidth(s[i]!.text))));
    const filled = slots.filter((n) => n > 0);
    const status = Math.max(STATUS_HEADER.length, filled.reduce((sum, n) => sum + n, 0) + filled.length - 1);
    // The lead (`● `), the cells with two spaces between them, one space at the end.
    const fixed = 2 + date + 2 + repo + 2 + status + 2 + 2 + pr + 1;
    return { date, repo, slots, status, title: Math.max(4, w - fixed), pr };
  }

  /** The status slots of a binder, each padded to its column so the slots line up from row to row. */
  private status(c: Columns, b: BinderSummary): string {
    const p = this.deps.palette;
    const parts = statusSlots(b).flatMap((s, i) => (c.slots[i]! > 0 ? [p.fg(s.color, s.text) + " ".repeat(c.slots[i]! - visibleWidth(s.text))] : []));
    return parts.join(" ").trimEnd();
  }

  private row(c: Columns, v: Record<"date" | "repo" | "status" | "title" | "pr", string>, lead: string, b?: BinderSummary): string {
    const p = this.deps.palette;
    const title = b && !b.title ? dim(p, "(untitled)") : oneLine(v.title);
    return `${lead}${cell(v.date, c.date)}  ${cell(v.repo, c.repo)}  ${cell(v.status, c.status)}  ${cell(title, c.title)}  ${cell(v.pr, c.pr)}`;
  }

  wheel(delta: number): void {
    const lines = Math.round(delta) || Math.sign(delta);
    if (lines === 0) return;
    const view = this.viewport;
    view.scroll.scrollBy(lines);
    this.tree.keepInView(view.view.top, view.view.height, lines < 0 ? "up" : "down");
  }

  clickBar(): void {}

  /** A click selects a binder; a click on the selected one opens it. */
  clickBody(y: number): void {
    const hit = this.tree.hitAt(this.viewport.view.top + y);
    if (!hit) return;
    this.tree.select(hit.key);
    const id = this.selected();
    if (hit.activate && id) this.deps.nav.openBinder(id);
  }

  title(): string {
    return "pi-binder · binders";
  }

  bar(): string {
    const p = this.deps.palette;
    if (this.mode === "search") return ` ${p.fg("muted", "Filter:")} ${this.query}${p.fg("accent", "▏")}`;
    return ` ${p.fg("muted", "Filter:")} ${this.query === "" ? dim(p, "/ to filter by repo, branch, PR or title") : this.query}`;
  }

  render(width: number, height: number): string[] {
    const { lines, focus, reveal } = this.tree.render(width);
    return padLines(this.viewport.render(lines, width, height, focus, reveal), height);
  }

  /** `X` (delete for good) works but is left out of the footer, so it is not pressed by accident. */
  hints(): Hint[] {
    if (this.mode === "search") {
      return [
        { key: "↑↓", label: "move" },
        { key: "Enter", label: "keep" },
        { key: "Esc", label: "clear" },
      ];
    }
    const id = this.selected();
    const hints: Hint[] = [{ key: "↑↓", label: "move" }];
    if (id) hints.push({ key: "Enter", label: "open" }, { key: "y", label: "copy id" });
    if (id) hints.push({ key: "Space", label: this.marked.has(id) ? "unselect" : "select" });
    if (this.marked.size > 0) hints.push({ key: "x", label: `trash ${this.marked.size}` });
    else if (id) hints.push({ key: "x", label: "trash" });
    hints.push({ key: "Esc", label: this.query !== "" ? "clear filter" : this.marked.size > 0 ? "unselect all" : this.options.hasBack() ? "back" : "close" });
    return hints;
  }

  handleInput(data: string): void {
    if (this.mode === "search") return this.searchKey(data);
    const kb = this.deps.keybindings;
    if (kb.matches(data, "tui.select.cancel")) {
      if (this.query !== "") this.setQuery("");
      else if (this.marked.size > 0) this.unmarkAll();
      else this.deps.nav.back();
      return;
    }
    if (kb.matches(data, "tui.select.confirm")) {
      const id = this.selected();
      if (id) this.deps.nav.openBinder(id);
      return;
    }
    if (kb.matches(data, "tui.select.up")) return this.tree.move(-1);
    if (kb.matches(data, "tui.select.down")) return this.tree.move(1);
    if (this.viewport.handleKey(data, kb)) return;
    const char = printable(data);
    if (matchesKey(data, "space")) this.toggleMark();
    else if (char === "/") this.mode = "search";
    else if (char === "x") this.remove(false);
    else if (char === "X") this.remove(true);
    else if (char === "y") {
      const id = this.selected();
      if (id) this.deps.actions.copy(id, "the session id");
    }
  }

  /** Keys while typing the filter: letters go into it, `Enter` keeps it, `Esc` clears it. */
  private searchKey(data: string): void {
    const kb = this.deps.keybindings;
    if (kb.matches(data, "tui.select.cancel")) {
      this.setQuery("");
      this.mode = "normal";
    } else if (kb.matches(data, "tui.select.confirm")) this.mode = "normal";
    else if (kb.matches(data, "tui.select.up")) this.tree.move(-1);
    else if (kb.matches(data, "tui.select.down")) this.tree.move(1);
    else if (matchesKey(data, "backspace")) this.setQuery([...this.query].slice(0, -1).join(""));
    // Letters filter, so only chords and the page keys scroll here.
    else if (!this.viewport.handleKey(data, kb, true)) {
      const char = printable(data);
      if (char !== undefined) this.setQuery(this.query + char);
    }
  }

  private setQuery(query: string): void {
    if (query === this.query) return;
    this.query = query;
    this.rebuild();
  }

  /** `Space`: selects or unselects the binder on the selected row. */
  private toggleMark(): void {
    const id = this.selected();
    if (!id) return;
    if (!this.marked.delete(id)) this.marked.add(id);
    this.tree.invalidate();
  }

  private unmarkAll(): void {
    this.marked.clear();
    this.tree.invalidate();
  }

  /** `x` moves the binders selected with `Space` (or the one on the selected row) to the trash, `X` deletes them for good, after a yes in a dialog. */
  private remove(permanent: boolean): void {
    const selected = this.selected();
    const ids = this.marked.size > 0 ? [...this.marked] : selected ? [selected] : [];
    if (ids.length === 0) return;
    const nav = this.deps.nav;
    const confirm = this.options.confirm;
    if (!confirm) return nav.note("Removing a binder needs a Pi session to confirm it.");

    const storageDir = this.deps.storageDir();
    const removing = this.all.filter((b) => ids.includes(b.rootId));
    const current = this.options.currentRootId;
    const names = removing
      .slice(0, NAMED_IN_DIALOG)
      .map((b) => `• ${[this.deps.clock.day(b.startedAt), b.repo, b.branch, b.title ?? "(untitled)"].filter(Boolean).join(" · ")}${b.rootId === current ? " (current session)" : ""}`);
    if (removing.length > NAMED_IN_DIALOG) names.push(`… and ${removing.length - NAMED_IN_DIALOG} more`);
    const linkers = new Set(ids.flatMap((id) => incomingLinks(this.all, id).map((l) => l.rootId)).filter((id) => !ids.includes(id)));
    const removesCurrent = ids.includes(current ?? "");
    const what = ids.length === 1 ? "this binder" : `these ${ids.length} binders`;
    const message = [
      permanent ? `Delete ${what} for good? This can't be undone.` : `Move ${what} to the trash?`,
      "",
      ...names,
      ...(linkers.size > 0 ? ["", `${linkers.size} other ${linkers.size === 1 ? "binder links" : "binders link"} to ${ids.length === 1 ? "it" : "them"}.`] : []),
    ].join("\n");

    // The current session's binder gets a second, separate question, so its warning is not lost in the first.
    const ask = async (): Promise<boolean> =>
      (await confirm(permanent ? "Delete binders" : "Move binders to the trash", message)) &&
      (!removesCurrent ||
        (await confirm("Remove the current session's binder", ids.length > 1 ? `${CURRENT_BINDER_WARNING}\n\nNo keeps all ${ids.length} binders.` : CURRENT_BINDER_WARNING)));
    nav.track(
      ask().then((yes) => {
        if (!yes) return;
        const done: string[] = [];
        let toFolder = 0;
        try {
          for (const id of ids) {
            if (permanent) deleteBinder(storageDir, id);
            // The OS trash; where there is none (no such program, a server), the storage dir's own `.trash`.
            else if (!this.deps.actions.trash(binderDir(storageDir, id))) {
              trashBinder(storageDir, id);
              toFolder++;
            }
            done.push(id);
          }
        } finally {
          for (const id of done) this.marked.delete(id);
          if (done.length > 0) this.options.onRemoved?.(done);
        }
        const count = (n: number) => (n === 1 ? "1 binder" : `${n} binders`);
        const toTrash = done.length - toFolder;
        const parts = [toTrash > 0 ? `${count(toTrash)} to the trash` : "", toFolder > 0 ? `${count(toFolder)} to ${join(storageDir, TRASH_DIR)}` : ""];
        nav.note(permanent ? `Deleted ${count(done.length)}.` : `Moved ${parts.filter(Boolean).join(" and ")}.`);
      }),
    );
  }
}
