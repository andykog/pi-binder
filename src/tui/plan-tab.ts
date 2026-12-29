import { generateDiffString, renderDiff } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { PlanRevision, StepChange } from "../derive.ts";
import { toDoc } from "../plan-doc.ts";
import { planTitle } from "../tools/format.ts";
import type { BinderModel } from "./model.ts";
import { PlanFind } from "./plan-find.ts";
import { RowTree } from "./rows.ts";
import type { Node } from "./rows.ts";
import type { ScreenDeps } from "./screen.ts";
import { STATUS } from "./steps.ts";
import { authorLabel, dim } from "./style.ts";
import { CHANGE_GLYPHS, RECORDS } from "./timeline.ts";

/**
 * The Plan tab: the latest revision's text (the plan text under the plan title), then its steps with their status, note and full description. Each
 * is a row that opens and collapses; they start open. `d` opens Plan edits: what each revision changed, as a diff of the
 * plan documents (see `toDoc`).
 */

const INDENT = "  ";

/** The plan document of a revision for a diff; nothing before the first revision. */
const docOf = (rev: PlanRevision | undefined): string => (rev ? toDoc(rev.markdown, rev.steps) : "");
/** A step's title as written when it has its number in it (`Step 1: Store`), else with the number in front: `1 Store`. */
export const stepLabel = (n: number, title: string): string => (new RegExp(`\\b${n}\\b`).test(title) ? title : `${n} ${title}`);
/** A body for the plan: no trailing blank lines, one blank line before it (under the row's title). */
function spaced(lines: string[]): string[] {
  const end = lines.findLastIndex((l) => stripTerminalSequences(l).trim() !== "") + 1;
  return end === 0 ? [] : ["", ...lines.slice(0, end)];
}
/** Marks a revision made after a step had left `pending`. */
const DEVIATION = `${RECORDS.deviation!.icon} during implementation`;
const WORDS = { added: "added", removed: "removed", reset: "reset", description: "description changed" } as const;

export class PlanTab {
  mode: "plan" | "edits" = "plan";
  /** The revision Plan edits shows (1-based). */
  revision = 1;
  /** The wrapped, colored text diff of a revision for a width: it takes a line diff and word diffs, so it is not made on every key. */
  private diff: { revision: number; width: number; lines: string[] } | undefined;
  /** The rows of the plan: the plan text and the steps. Bodies are never cut. */
  private readonly rows: RowTree;
  private stale = true;
  /** Rows that were shown before: a new row starts open, one the user collapsed stays collapsed. */
  private readonly known = new Set<string>();
  /** `/`: the search in the plan (not in Plan edits). */
  readonly find: PlanFind;

  constructor(
    private readonly deps: ScreenDeps,
    private model: BinderModel,
  ) {
    this.rows = new RowTree({ palette: deps.palette, markdown: (t, w) => deps.markdown(t, w), bodyLimit: Number.POSITIVE_INFINITY, rail: false });
    this.find = new PlanFind(deps.palette);
  }

  setModel(model: BinderModel): void {
    this.model = model;
    this.diff = undefined;
    this.stale = true;
    this.revision = Math.min(this.revision, Math.max(1, model.d.revisions.length));
  }

  /** The theme changed. */
  invalidate(): void {
    this.diff = undefined;
    this.stale = true;
  }

  /** The rows of the plan, built again after the model or the theme changed. */
  tree(): RowTree {
    if (this.stale) {
      this.stale = false;
      const nodes = this.nodes();
      for (const node of nodes) {
        if (node.kind === "entry" && !this.known.has(node.key)) {
          this.known.add(node.key);
          this.rows.open.add(node.key);
        }
      }
      this.rows.setNodes(nodes);
    }
    return this.rows;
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
    const before = docOf(revisions[rev.revision - 2]);
    const after = docOf(rev);
    const lines = [`Plan edits · revision ${rev.revision} of ${revisions.length} · ${this.when(rev)} · ${authorLabel(rev.event)}`];
    if (rev.copiedFrom) lines.push(`copied from binder ${rev.copiedFrom.root_session.slice(0, 8)}`);
    if (this.deviates(rev)) lines.push(DEVIATION);
    lines.push("", "Step changes");
    if (rev.changes.length === 0) lines.push("No step changes.");
    for (const c of rev.changes) lines.push(`${CHANGE_GLYPHS[c.kind]} ${c.n} ${c.title} · ${WORDS[c.kind]}`);
    lines.push("", "Plan");
    lines.push(before === after ? "No changes." : generateDiffString(before, after).diff);
    return lines.join("\n");
  }

  private deviates(rev: PlanRevision): boolean {
    return this.model.d.deviations.some((x) => x.kind === "revision" && x.revision === rev);
  }

  private when(rev: PlanRevision): string {
    const clock = this.deps.clock;
    return `${clock.dayLabel(rev.event.ts)} ${clock.time(rev.event.ts)}`;
  }

  /** The lines of Plan edits for a width; the screen scrolls them. */
  lines(width: number): string[] {
    const revisions = this.model.d.revisions;
    const inner = Math.max(1, width - INDENT.length * 2);
    const indent = (lines: string[]): string[] => lines.map((l) => INDENT + truncateToWidth(l, inner));
    return this.editsLines(revisions[this.revision - 1]!, revisions.length, inner, indent);
  }

  /** A header line, then the plan text under the plan title and one row per step, each with its full text. */
  private nodes(): Node[] {
    const p = this.deps.palette;
    const revisions = this.model.d.revisions;
    const rev = revisions.at(-1);
    if (!rev) return [{ key: "none", kind: "info", title: dim(p, "No plan.") }];
    const title = rev.markdown.trim() !== "" ? planTitle(rev.markdown) : "Plan";
    const nodes: Node[] = [
      { key: "head", kind: "info", title: dim(p, `revision ${rev.revision} of ${revisions.length} · ${this.when(rev)} · ${authorLabel(rev.event)}`) },
      { key: "head-gap", kind: "info", title: "" },
    ];
    if (rev.markdown.trim() !== "") {
      // The row is titled with the plan title; its first line is left out of the body when that is the title.
      const [first = "", ...rest] = rev.markdown.trim().split(/\r?\n/);
      const text = first.trim().replace(/^#{1,6}\s+/, "").replace(/\s+#+\s*$/, "") === title ? rest.join("\n").trim() : rev.markdown.trim();
      nodes.push({ key: "intro", kind: "entry", icon: p.fg("mdHeading", "▤"), title: p.bold(title), ...(text !== "" ? { body: { render: (width: number) => ({ lines: spaced(this.deps.markdown(text, width)) }) } } : {}) });
    }
    else if (rev.steps.length === 0) nodes.push({ key: "empty", kind: "info", title: dim(p, "No plan text.") });
    for (const s of this.model.d.currentSteps) {
      nodes.push({ key: `gap:${s.n}`, kind: "info", title: "" });
      const look = STATUS[s.status];
      const status = p.fg(look.color, look.text);
      const note = s.status === "blocked" || s.status === "cancelled" ? s.statusUpdate?.note?.trim() : undefined;
      const description = s.description?.trim();
      nodes.push({
        key: `step:${s.n}`,
        kind: "entry",
        icon: p.fg(look.color, look.icon),
        title: p.bold(stepLabel(s.n, s.title)),
        openTitle: `${p.bold(stepLabel(s.n, s.title))}  ${status}`,
        badge: status,
        ...(note || description
          ? {
              body: {
                render: (width: number) => {
                  return { lines: spaced([...(note ? wrapTextWithAnsi(dim(p, note), width) : []), ...(note && description ? [""] : []), ...(description ? this.deps.markdown(description, width) : [])]) };
                },
              },
            }
          : {}),
      });
    }
    return nodes;
  }

  private editsLines(rev: PlanRevision, total: number, inner: number, indent: (lines: string[]) => string[]): string[] {
    const p = this.deps.palette;
    const previous = this.model.d.revisions[rev.revision - 2];
    const header = `${p.bold("Plan edits")}${dim(p, ` · revision ${rev.revision} of ${total} · ${this.when(rev)} · ${authorLabel(rev.event)}`)}`;
    const lines = [header];
    if (rev.copiedFrom) lines.push(dim(p, `copied from binder ${rev.copiedFrom.root_session.slice(0, 8)}`));
    if (this.deviates(rev)) lines.push(p.fg(RECORDS.deviation!.color, DEVIATION));
    lines.push("", p.bold("Step changes"));
    const colors = { added: "success", removed: "error", reset: "warning", description: "muted" } as const;
    const change = (c: StepChange): string => `${p.fg(colors[c.kind], CHANGE_GLYPHS[c.kind])} ${c.n} ${c.title}${dim(p, ` · ${WORDS[c.kind]}`)}`;
    if (rev.changes.length === 0) lines.push(dim(p, "No step changes."));
    else lines.push(...rev.changes.map(change));
    lines.push("", p.bold("Plan"));
    const before = docOf(previous);
    const after = docOf(rev);
    if (before === after) lines.push(dim(p, "No changes."));
    else {
      if (this.diff?.revision !== rev.revision || this.diff.width !== inner) {
        const { diff } = generateDiffString(before, after);
        this.diff = { revision: rev.revision, width: inner, lines: renderDiff(diff).split("\n").flatMap((line) => wrapTextWithAnsi(line, inner)) };
      }
      lines.push(...this.diff.lines);
    }
    return indent(lines);
  }
}
