import { Type } from "typebox";
import { derive, latestMeta } from "../derive.ts";
import type { Derived } from "../derive.ts";
import { getPlan, statusLabel, stepViews } from "../plan.ts";
import { BinderError, idKind } from "../store.ts";
import type { Binder } from "../store.ts";
import type { ToolEnv } from "./context.ts";
import { clip, planTitle } from "./format.ts";
import { buildReport, deviationData, deviationLine, getItem, itemLine } from "./report.ts";
import { binderTool } from "./shared.ts";
import { titleOf } from "./validate.ts";

const MAX_STEP_LINES = 30;
const MAX_REQUIREMENTS = 20;
const MAX_ITEMS = 20;
const LAST_DEVIATIONS = 3;

const metaText = (d: Derived, key: string): string | undefined => {
  const value = latestMeta(d, key)?.value;
  return typeof value === "string" ? value : undefined;
};

/** The text of `binder_status`. It is bounded: long lists are cut and the rest is counted. */
export function buildStatus(binder: Binder): { text: string; data: Record<string, unknown> } {
  const events = binder.events();
  if (events.length === 0) {
    return { text: "No binder yet: it starts with the first write. No plan.", data: { exists: false, revision: null, steps: [], findings: [], verifications: [], deviations: [], requirements: [], decisions: [] } };
  }
  const d = derive(events);
  const current = d.revisions.at(-1);
  const lines: string[] = [];

  const steps = stepViews(d);
  if (!current) lines.push("No plan.");
  else {
    const done = steps.filter((s) => s.status === "done").length;
    lines.push(`Plan: ${clip(metaText(d, "title") ?? planTitle(current.markdown))} · revision ${current.revision} · ${steps.length === 0 ? "no steps" : `${done}/${steps.length} steps done`}`);
    const open = (s: (typeof steps)[number]) => s.status === "pending" || s.status === "in_progress" || s.status === "blocked";
    const shown = steps.length <= MAX_STEP_LINES ? steps : steps.filter(open);
    if (steps.length > MAX_STEP_LINES) lines.push(`(${steps.length} steps; only the ${shown.length} open ones are listed)`);
    for (const s of shown) lines.push(`  ${s.n} ${clip(s.title, 80)} · ${statusLabel(s.status)}`);
  }

  const list = (heading: string, all: string[], cap: number) => {
    if (all.length === 0) return;
    lines.push(`${heading} (${all.length}):`, ...all.slice(0, cap).map((l) => `  ${l}`));
    if (all.length > cap) lines.push(`  … and ${all.length - cap} more`);
  };

  const findings = d.findings.filter((f) => f.state === "open" || f.state === "blocked");
  const findingLine = (f: (typeof findings)[number]) =>
    itemLine(f.id, titleOf(f.latest), [typeof f.latest.severity === "string" ? f.latest.severity : undefined, f.state === "blocked" ? "blocked" : undefined, f.latest.step !== undefined ? `step ${String(f.latest.step)}` : undefined]);
  list("Open findings", findings.filter((f) => f.state === "open").map(findingLine), MAX_ITEMS);
  list("Blocked findings", findings.filter((f) => f.state === "blocked").map(findingLine), MAX_ITEMS);

  // A failed check counts until a later pass of the same check (same title) or of the same step.
  const norm = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
  const failed = d.verifications.filter(
    (v, i) =>
      v.state === "fail" &&
      !d.verifications
        .slice(i + 1)
        .some((w) => w.state === "pass" && (norm(titleOf(w.event)) === norm(titleOf(v.event)) || (v.event.step !== undefined && w.event.step === v.event.step))),
  );
  list("Failed verifications", failed.map((v) => itemLine(v.id, titleOf(v.event), [v.event.step !== undefined ? `step ${String(v.event.step)}` : undefined])), MAX_ITEMS);

  const deviations = deviationData(d, binder);
  if (deviations.length > 0) {
    lines.push(`Deviations from the plan: ${deviations.length}${deviations.length > LAST_DEVIATIONS ? `, last ${LAST_DEVIATIONS}` : ""}:`);
    lines.push(...deviations.slice(-LAST_DEVIATIONS).map((dev) => `  ${clip(deviationLine(dev))}`));
  }

  const active = (type: string) => d.records.filter((r) => r.type === type && r.state === "active");
  list("Requirements", active("requirement").map((r) => itemLine(r.id, titleOf(r.event))), MAX_REQUIREMENTS);
  list("Decisions", active("decision").map((r) => itemLine(r.id, titleOf(r.event))), MAX_REQUIREMENTS);

  const branch = metaText(d, "branch");
  const pr = metaText(d, "pr");
  if (branch || pr) lines.push([branch ? `Branch: ${branch}` : undefined, pr ? `PR: ${pr}` : undefined].filter(Boolean).join(" · "));

  const data = {
    exists: true,
    revision: current?.revision ?? null,
    steps,
    findings: findings.map((f) => ({ id: f.id, title: titleOf(f.latest), state: f.state })),
    verifications: failed.map((v) => ({ id: v.id, title: titleOf(v.event), state: v.state })),
    deviations: deviations.map((dev) => ({ ...dev, line: deviationLine(dev) })),
    requirements: active("requirement").map((r) => ({ id: r.id, title: titleOf(r.event) })),
    decisions: active("decision").map((r) => ({ id: r.id, title: titleOf(r.event) })),
    branch: branch ?? null,
    pr: pr ?? null,
  };
  return { text: lines.join("\n"), data };
}

const anyObject = (description: string) => Type.Object({}, { additionalProperties: true, description });

export const readTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_status",
    label: "Binder: status",
    description:
      "Bounded summary of this binder (about 1–2 KB): the plan with step statuses, open and blocked findings, failed verifications, deviations, active requirements and decisions, branch and PR. Every item has its id, to pass to binder_get or an update tool. Read it before you continue work in a session that has a binder.",
    promptSnippet: "Read a bounded summary of the binder: plan, steps, open findings, failed checks, deviations",
    promptGuidelines: [
      "The binder tools keep the engineering story of this work (plan, steps, findings, checks, deviations, decisions) for the user, PR reviewers and later sessions, which may see only the binder. Record as things happen, and record what the code and the chat won't show later: why, not what. Don't record routine actions.",
    ],
    parameters: Type.Object({}),
    outputSchema: anyObject("The summary as data: revision, steps, open findings, failed verifications, deviations, requirements, decisions, branch, PR"),
    run(call) {
      call.env.seen.markCurrent(call.plan.sessionId, call.binder.events());
      return buildStatus(call.binder);
    },
  }),

  binderTool(env, {
    name: "binder_get_plan",
    label: "Binder: get plan",
    description: "Read the current plan: the full Markdown, and the steps with number, title, description and status.",
    promptSnippet: "Read the current plan (Markdown and steps with their status)",
    promptGuidelines: ["When the plan is not in your context (after compaction, after a resume, in a subagent), read it with binder_get_plan."],
    parameters: Type.Object({}),
    outputSchema: Type.Object({
      markdown: Type.String(),
      steps: Type.Array(Type.Object({ n: Type.Integer(), title: Type.String(), description: Type.Optional(Type.String()), status: Type.String() })),
    }),
    run: (call) => getPlan(call.plan),
  }),

  binderTool(env, {
    name: "binder_get",
    label: "Binder: get item",
    description: "Read one item of this binder with its full text, its state, its updates (with their notes) and its artifacts.",
    promptSnippet: "Read one binder item (finding, verification, record) in full",
    promptGuidelines: ["Read the full text of a finding, requirement or other item with binder_get, using the id from binder_status."],
    parameters: Type.Object({ id: Type.String({ description: "An event id, from binder_status, a tool result or a message" }) }),
    outputSchema: anyObject("The event, its state, updates and artifacts"),
    run(call, p) {
      const id = typeof p.id === "string" ? p.id.trim() : "";
      if (idKind(id) === undefined) throw new BinderError(`"${id}" is not a binder id: ids start with pln_, fnd_, ver_, rec_, upd_ or met_`);
      const found = getItem(call.binder, id);
      if (!found) throw new BinderError(`${id} is not in this binder`);
      return found;
    },
  }),

  binderTool(env, {
    name: "binder_get_report",
    label: "Binder: get report",
    description:
      "The full report of this binder as Markdown: steps with status, deviations, all findings with their threads, verifications, requirements, decisions, notes and reports, artifacts, links, branch and PR. Not capped: it can be 20–50 KB. The plan text is in binder_get_plan.",
    promptSnippet: "Read the full binder report, to write a PR description or a report",
    promptGuidelines: ["When you write a PR description or a report from the binder, read it with binder_get_report."],
    parameters: Type.Object({}),
    outputSchema: anyObject("The report as data"),
    run: (call) => buildReport(call.binder),
  }),
];
