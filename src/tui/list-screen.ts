import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { listBinders, matchBinders } from "./model.ts";
import type { BinderSummary } from "./model.ts";
import { RowTree } from "./rows.ts";
import type { Node } from "./rows.ts";
import { padLines } from "./screen.ts";
import type { Hint, Screen, ScreenDeps } from "./screen.ts";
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
}

interface Columns {
  date: number;
  repo: number;
  branch: number;
  pr: number;
  open: number;
  title: number;
}

const cell = (text: string, width: number): string => truncateToWidth(text, width, "…", true);

/** The binder list: date, repo, branch, PR, title, open findings. Typing filters it. */
export class ListScreen implements Screen {
  query: string;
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
      render: (w) => dim(p, this.row(columns(w), { date: "DATE", repo: "REPO", branch: "BRANCH", pr: "PR", title: "TITLE", open: "OPEN" }, "  ")),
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
              branch: b.branch ?? "",
              pr: b.prNumber !== undefined ? `#${b.prNumber}` : "",
              title: b.title ?? "",
              open: b.openFindings > 0 ? String(b.openFindings) : "",
            },
            b.rootId === this.options.currentRootId ? p.fg("accent", "● ") : "  ",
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
    const open = 4;
    const repo = Math.max(4, Math.min(longest((b) => b.repo), narrow ? 12 : 18));
    let branch = Math.max(6, Math.min(longest((b) => b.branch ?? ""), narrow ? 16 : 28));
    const fixed = (b: number) => 2 + date + 2 + repo + 2 + b + 2 + pr + 2 + open + 1 + 2;
    if (w - fixed(branch) < 12) branch = Math.max(6, branch - (12 - (w - fixed(branch))));
    return { date, repo, branch, pr, open, title: Math.max(4, w - fixed(branch)) };
  }

  private row(c: Columns, v: Record<"date" | "repo" | "branch" | "pr" | "title" | "open", string>, lead: string, b?: BinderSummary): string {
    const p = this.deps.palette;
    const title = b && !b.title ? dim(p, "(untitled)") : oneLine(v.title);
    const open = " ".repeat(Math.max(0, c.open - visibleWidth(v.open))) + v.open;
    return `${lead}${cell(v.date, c.date)}  ${cell(v.repo, c.repo)}  ${cell(v.branch, c.branch)}  ${cell(v.pr, c.pr)}  ${cell(title, c.title)}  ${b && b.openFindings > 0 ? p.fg("warning", open) : open}`;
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
    return ` ${p.fg("muted", "Filter:")} ${this.query === "" ? dim(p, "type to filter by repo, branch, PR or title") : `${this.query}${p.fg("accent", "▏")}`}`;
  }

  render(width: number, height: number): string[] {
    const { lines, focus, reveal } = this.tree.render(width);
    return padLines(this.viewport.render(lines, width, height, focus, reveal), height);
  }

  hints(): Hint[] {
    const hints: Hint[] = [{ key: "↑↓", label: "select" }];
    if (this.selected()) hints.push({ key: "Enter", label: "open" });
    hints.push({ key: "Esc", label: this.query !== "" ? "clear filter" : this.options.hasBack() ? "back" : "close" });
    return hints;
  }

  handleInput(data: string): void {
    const kb = this.deps.keybindings;
    if (kb.matches(data, "tui.select.cancel")) {
      if (this.query !== "") {
        this.query = "";
        this.rebuild();
        return;
      }
      return this.deps.nav.back();
    }
    if (kb.matches(data, "tui.select.confirm")) {
      const id = this.selected();
      if (id) this.deps.nav.openBinder(id);
      return;
    }
    if (kb.matches(data, "tui.select.up")) return this.tree.move(-1);
    if (kb.matches(data, "tui.select.down")) return this.tree.move(1);
    if (matchesKey(data, "backspace")) {
      if (this.query !== "") {
        this.query = [...this.query].slice(0, -1).join("");
        this.rebuild();
      }
      return;
    }
    // Letters filter, so only chords and the page keys scroll here.
    if (this.viewport.handleKey(data, kb, true)) return;
    const char = printable(data);
    if (char !== undefined) {
      this.query += char;
      this.rebuild();
    }
  }
}
