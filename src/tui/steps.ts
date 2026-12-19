import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { PlanDeviation, PlanRevision, StepRun, StepState } from "../derive.ts";
import { planTitle } from "../tools/format.ts";
import { titleOf } from "../tools/validate.ts";
import type { Node } from "./rows.ts";
import { ACTIONS, CHANGE_GLYPHS, createEntries, withoutLinks } from "./timeline.ts";
import type { TimelineEnv } from "./timeline.ts";
import { dim, oneLine, toned } from "./style.ts";

/** The Steps tab: the steps of the latest revision, the deviations list, and the earlier steps. */

/** How a step status looks, here and on the Plan tab. */
export const STATUS: Record<StepState, { icon: string; color: ThemeColor; text: string }> = {
  pending: { icon: "○", color: "muted", text: "pending" },
  in_progress: { icon: "●", color: "warning", text: "in progress" },
  done: { icon: "✓", color: "success", text: "done" },
  blocked: { icon: "⊘", color: "warning", text: "blocked" },
  cancelled: { icon: "✕", color: "dim", text: "cancelled" },
};

const VERIFICATION: Record<string, { icon: string; color: ThemeColor }> = {
  pass: { icon: "✓", color: "success" },
  fail: { icon: "✗", color: "error" },
  blocked: { icon: "⊘", color: "warning" },
};

const MAX_TITLE_COLUMN = 28;

const padTo = (text: string, width: number): string => text + " ".repeat(Math.max(0, width - visibleWidth(text)));
const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The text of a plan revision's step changes, as the Deviations list shows it: `+ 3 Session lookup, ↻ 2 Copy plan`. */
function changesText(rev: PlanRevision): string {
  const shown = rev.changes.slice(0, 3).map((c) => `${CHANGE_GLYPHS[c.kind]} ${c.n} ${c.title}`).join(", ");
  return rev.changes.length > 3 ? `${shown}, …` : shown || "text changed";
}

export function buildSteps(env: TimelineEnv): Node[] {
  const { model, palette: p } = env;
  const { d } = model;
  const ent = createEntries(env);
  const info = (key: string, title: string): Node => ({ key, kind: "info", title });
  const nodes: Node[] = [];

  const latest = d.revisions.at(-1);
  if (!latest) nodes.push(info("none", dim(p, "No plan.")));
  else {
    const title = latest.markdown.trim() !== "" ? planTitle(latest.markdown) : "Plan";
    const count = `${latest.steps.length} step${latest.steps.length === 1 ? "" : "s"}`;
    nodes.push(info("head", p.bold(title) + dim(p, ` · revision ${latest.revision} of ${d.revisions.length} · ${count}`)));
    nodes.push(info("head-gap", ""));
  }

  const statusText = (run: StepRun): string => {
    const s = STATUS[run.status];
    return p.fg(s.color, `${s.icon} ${s.text}`);
  };
  const commitOf = (run: StepRun): string | undefined => run.statusUpdate?.commit?.slice(0, 7);
  const verificationText = (run: StepRun): string | undefined => {
    const v = run.verification;
    if (!v) return undefined;
    const look = VERIFICATION[v.state] ?? VERIFICATION.fail!;
    return p.fg(look.color, `${look.icon} ${oneLine(titleOf(v.event)) || "check"}`);
  };
  const noteOf = (run: StepRun): string | undefined => (run.status === "blocked" || run.status === "cancelled" ? run.statusUpdate?.note : undefined);

  /** The rows a step opens to: when it started, then everything recorded about it. */
  const history = (run: StepRun, index: number): Node[] => {
    const rows: Node[] = [{ key: `s${index}:added`, kind: "entry", icon: p.fg("mdHeading", "▤"), title: dim(p, `Added in plan revision ${run.startedBy}`), thread: true }];
    for (const event of run.history) {
      let node = withoutLinks(ent.tabEntry(event, { prefix: `s${index}:`, inStep: true }), (t) => t.type === "step");
      const action = typeof event.action === "string" ? event.action : "";
      if (event.type === "update" && ACTIONS[action]) {
        const spec = ACTIONS[action]!;
        const commit = typeof event.commit === "string" && event.commit !== "" ? dim(p, ` · ${event.commit.slice(0, 7)}`) : "";
        node = { ...node, title: toned(p, event, p.fg(spec.color, cap(spec.step))) + commit };
      }
      rows.push({ ...node, thread: true });
    }
    return rows;
  };

  /** The columns of the current steps' rows. */
  interface Columns {
    titleW: number;
    statusW: number;
    commits: boolean;
  }
  const numWidth = (runs: readonly StepRun[]): number => Math.max(...runs.map((r) => String(r.n).length));

  /** `cols`: the columns of a current step; an earlier step (reset or removed) has just its title and revision. */
  const stepNode = (run: StepRun, numW: number, cols: Columns | undefined): Node => {
    const index = d.steps.indexOf(run);
    const suffix = cols ? "" : ` (rev ${run.startedBy})`;
    const name = oneLine(run.title) + suffix;
    const commit = commitOf(run);
    const meta = [statusText(run), commit ? dim(p, commit) : undefined, verificationText(run), noteOf(run) ? dim(p, oneLine(noteOf(run)!)) : undefined].filter((x): x is string => x !== undefined);
    const tail = noteOf(run) !== undefined ? dim(p, oneLine(noteOf(run)!)) : verificationText(run);
    const parts = !cols
      ? [truncateToWidth(oneLine(run.title), 60, "…") + suffix]
      : [padTo(truncateToWidth(name, cols.titleW, "…"), cols.titleW), padTo(statusText(run), cols.statusW), ...(cols.commits ? [padTo(commit ? dim(p, commit) : "", 7)] : []), ...(tail ? [tail] : [])];
    const ended = run.endedBy !== undefined ? dim(p, `${run.endReason === "removed" ? "removed" : "reset"} in rev ${run.endedBy}`) : undefined;
    return {
      key: `step:${index}`,
      ref: `step:${index}`,
      kind: "entry",
      icon: p.fg("muted", String(run.n).padStart(numW)),
      title: parts.join("  ").trimEnd(),
      openTitle: name,
      ...(ended ? { badge: ended } : {}),
      facet: { type: "step", state: run.status },
      meta: meta.join(dim(p, " · ")),
      ...(run.description ? { body: { markdown: run.description } } : {}),
      children: history(run, index),
      tail: 8,
    };
  };

  if (latest) {
    if (latest.steps.length === 0) nodes.push(info("no-steps", dim(p, "No steps.")));
    else {
      const runs = d.currentSteps;
      const cols: Columns = {
        titleW: Math.min(MAX_TITLE_COLUMN, Math.max(...runs.map((r) => visibleWidth(oneLine(r.title))))),
        statusW: Math.max(...runs.map((r) => visibleWidth(statusText(r)))),
        commits: runs.some((r) => commitOf(r) !== undefined),
      };
      const numW = numWidth(runs);
      for (const run of runs) nodes.push(stepNode(run, numW, cols));
    }
  }

  // Deviations: plan changes during implementation, cancelled steps, deviation records.
  if (d.deviations.length > 0) {
    const tag = (deviation: PlanDeviation): string => (deviation.kind === "revision" ? `rev ${deviation.revision.revision}` : deviation.kind === "cancelled" ? `step ${deviation.step.n}` : deviation.record.event.step !== undefined ? `step ${String(deviation.record.event.step)}` : "—");
    const tagW = Math.max(...d.deviations.map((x) => visibleWidth(tag(x))));
    nodes.push(info("gap-dev", ""));
    nodes.push(info("dev-head", p.bold(`Deviations (${d.deviations.length})`)));
    for (const deviation of d.deviations) {
      const prefix = "dev:";
      const label = dim(p, padTo(tag(deviation), tagW));
      if (deviation.kind === "record") {
        const node = ent.tabEntry(deviation.record.event, { prefix });
        const text = oneLine(titleOf(deviation.record.event)) || "(untitled)";
        nodes.push({ ...node, title: `${label}  ${toned(p, deviation.record.event, text)}` });
      } else if (deviation.kind === "revision") {
        const node = ent.tabEntry(deviation.revision.event, { prefix });
        nodes.push({ ...node, title: `${label}  ${toned(p, deviation.revision.event, `Plan changed: ${changesText(deviation.revision)}`)}` });
      } else {
        const event = deviation.step.statusUpdate!.event;
        const node = ent.tabEntry(event, { prefix });
        const note = deviation.note ? `: ${oneLine(deviation.note)}` : "";
        nodes.push({ ...node, title: `${label}  ${toned(p, event, `Cancelled${note}`)}` });
      }
    }
  }

  // Earlier steps: reset and removed, collapsed.
  if (d.earlierSteps.length > 0) {
    const numW = numWidth(d.earlierSteps);
    nodes.push(info("gap-earlier", ""));
    nodes.push({
      key: "earlier",
      kind: "entry",
      icon: "",
      title: p.bold(`Earlier steps (${d.earlierSteps.length})`),
      children: d.earlierSteps.map((run) => stepNode(run, numW, undefined)),
    });
  }
  return nodes;
}
