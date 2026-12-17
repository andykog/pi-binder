import { generateDiffString, renderDiff } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { PlanRevision, StepChange } from "../derive.ts";
import { planTitle } from "../tools/format.ts";
import type { BinderModel } from "./model.ts";
import type { ScreenDeps } from "./screen.ts";
import { authorLabel, dim } from "./style.ts";
import { CHANGE_GLYPHS } from "./timeline.ts";

/** The Plan tab: the latest revision's Markdown. `d` opens Plan edits: what each revision changed. */

const INDENT = "  ";
const WORDS = { added: "added", removed: "removed", reset: "reset", description: "description changed" } as const;

export class PlanTab {
  mode: "plan" | "edits" = "plan";
  /** The revision Plan edits shows (1-based). */
  revision = 1;
  /** The wrapped, colored text diff of a revision for a width: it takes a line diff and word diffs, so it is not made on every key. */
  private diff: { revision: number; width: number; lines: string[] } | undefined;

  constructor(
    private readonly deps: ScreenDeps,
    private model: BinderModel,
  ) {}

  setModel(model: BinderModel): void {
    this.model = model;
    this.diff = undefined;
    this.revision = Math.min(this.revision, Math.max(1, model.d.revisions.length));
  }

  /** The theme changed. */
  invalidate(): void {
    this.diff = undefined;
  }

  get hasPlan(): boolean {
    return this.model.d.revisions.length > 0;
  }

  /** Plan edits at a revision (a link, or `d` for the latest). False without a plan or when the revision does not exist. */
  showEdits(revision?: number): boolean {
    const count = this.model.d.revisions.length;
    const at = revision ?? count;
    if (at < 1 || at > count) return false;
    this.mode = "edits";
    this.revision = at;
    return true;
  }

  /** `←` / `→` in Plan edits: an older or newer revision. */
  step(delta: number): void {
    if (this.mode === "edits") this.revision = Math.max(1, Math.min(this.model.d.revisions.length, this.revision + delta));
  }

  back(): boolean {
    if (this.mode === "plan") return false;
    this.mode = "plan";
    return true;
  }

  /** The latest revision, which `e` edits. */
  get latest(): PlanRevision | undefined {
    return this.model.d.revisions.at(-1);
  }

  /** Plan edits of the shown revision as plain text: what `e` opens (a read-only file). */
  editsText(): string {
    const revisions = this.model.d.revisions;
    const rev = revisions[this.revision - 1];
    if (!rev) return "";
    const before = revisions[rev.revision - 2]?.markdown ?? "";
    const lines = [`Plan edits · revision ${rev.revision} of ${revisions.length} · ${this.when(rev)} · ${authorLabel(rev.event)}`];
    if (rev.copiedFrom) lines.push(`copied from binder ${rev.copiedFrom.root_session.slice(0, 8)}`);
    lines.push("", "Step changes");
    if (rev.changes.length === 0) lines.push("No step changes.");
    for (const c of rev.changes) lines.push(`${CHANGE_GLYPHS[c.kind]} ${c.n} ${c.title} · ${WORDS[c.kind]}`);
    lines.push("", "Plan text");
    lines.push(before === rev.markdown ? (rev.markdown.trim() === "" ? "No plan text." : "No text changes.") : generateDiffString(before, rev.markdown).diff);
    return lines.join("\n");
  }

  private when(rev: PlanRevision): string {
    const clock = this.deps.clock;
    return `${clock.dayLabel(rev.event.ts)} ${clock.time(rev.event.ts)}`;
  }

  /** All lines for a width; the screen scrolls them. */
  lines(width: number): string[] {
    const p = this.deps.palette;
    const revisions = this.model.d.revisions;
    if (revisions.length === 0) return ["", `${INDENT}${dim(p, "No plan.")}`];
    const inner = Math.max(1, width - INDENT.length * 2);
    const indent = (lines: string[]): string[] => lines.map((l) => INDENT + truncateToWidth(l, inner));
    return this.mode === "plan" ? this.planLines(revisions.at(-1)!, revisions.length, inner, indent) : this.editsLines(revisions[this.revision - 1]!, revisions.length, inner, indent);
  }

  private planLines(rev: PlanRevision, total: number, inner: number, indent: (lines: string[]) => string[]): string[] {
    const p = this.deps.palette;
    const title = rev.markdown.trim() !== "" ? planTitle(rev.markdown) : "Plan";
    const header = `${p.bold(title)}${dim(p, ` · revision ${rev.revision} of ${total} · ${this.when(rev)} · ${authorLabel(rev.event)}`)}`;
    const body = rev.markdown.trim() !== "" ? this.deps.markdown(rev.markdown.trim(), inner) : [dim(p, "No plan text.")];
    return indent([header, "", ...body]);
  }

  private editsLines(rev: PlanRevision, total: number, inner: number, indent: (lines: string[]) => string[]): string[] {
    const p = this.deps.palette;
    const previous = this.model.d.revisions[rev.revision - 2];
    const header = `${p.bold("Plan edits")}${dim(p, ` · revision ${rev.revision} of ${total} · ${this.when(rev)} · ${authorLabel(rev.event)}`)}`;
    const lines = [header];
    if (rev.copiedFrom) lines.push(dim(p, `copied from binder ${rev.copiedFrom.root_session.slice(0, 8)}`));
    lines.push("", p.bold("Step changes"));
    const colors = { added: "success", removed: "error", reset: "warning", description: "muted" } as const;
    const change = (c: StepChange): string => `${p.fg(colors[c.kind], CHANGE_GLYPHS[c.kind])} ${c.n} ${c.title}${dim(p, ` · ${WORDS[c.kind]}`)}`;
    if (rev.changes.length === 0) lines.push(dim(p, "No step changes."));
    else lines.push(...rev.changes.map(change));
    lines.push("", p.bold("Plan text"));
    const before = previous?.markdown ?? "";
    if (before === rev.markdown) lines.push(dim(p, rev.markdown.trim() === "" ? "No plan text." : "No text changes."));
    else {
      if (this.diff?.revision !== rev.revision || this.diff.width !== inner) {
        const { diff } = generateDiffString(before, rev.markdown);
        this.diff = { revision: rev.revision, width: inner, lines: renderDiff(diff).split("\n").flatMap((line) => wrapTextWithAnsi(line, inner)) };
      }
      lines.push(...this.diff.lines);
    }
    return indent(lines);
  }
}
