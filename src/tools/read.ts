import { Type } from "typebox";
import { currentPr, deriveCached, latestMeta } from "../derive.ts";
import type { Derived } from "../derive.ts";
import { currentDoc, readPlan, rangeText, statusLabel } from "../plan.ts";
import { normalizeTitle } from "../plan-doc.ts";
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

/** The failed checks that still count: a failed check counts until a later pass of the same check (same title) or of the same step. */
export const failedVerifications = (d: Derived): Derived["verifications"] =>
  d.verifications.filter(
    (v, i) =>
      v.state === "fail" &&
      !d.verifications
        .slice(i + 1)
        .some((w) => w.state === "pass" && (normalizeTitle(titleOf(w.event)) === normalizeTitle(titleOf(v.event)) || (v.event.step !== undefined && w.event.step === v.event.step))),
  );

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
  const d = deriveCached(events);
  const current = d.revisions.at(-1);
  const lines: string[] = [];

  const steps = currentDoc(d)?.steps ?? [];
  if (!current) lines.push("No plan.");
  else {
    const done = steps.filter((s) => s.status === "done").length;
    lines.push(`Plan: ${clip(planTitle(current.markdown))} · revision ${current.revision} · ${steps.length === 0 ? "no steps" : `${done}/${steps.length} steps done`}`);
    const open = (s: (typeof steps)[number]) => s.status === "pending" || s.status === "in_progress" || s.status === "blocked";
    const shown = steps.length <= MAX_STEP_LINES ? steps : steps.filter(open);
    if (steps.length > MAX_STEP_LINES) lines.push(`(${steps.length} steps; only the ${shown.length} open ones are listed)`);
    for (const s of shown) lines.push(`  ${s.n} ${clip(s.title, 80)} · ${statusLabel(s.status)} · lines ${rangeText(s)}`);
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

  const failed = failedVerifications(d);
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
  const pr = currentPr(d)?.url;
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
      "Bounded summary of the binder with item ids: plan, step statuses and line ranges, open findings, failed checks, deviations, requirements, decisions, branch, PR. Read it before you continue work in a session that has a binder.",
    promptGuidelines: [
      "The binder tools keep the engineering story of this work for the user, reviewers and later sessions, who may see only the binder. Record as things happen: why, not what. Skip routine actions.",
    ],
    parameters: Type.Object({}),
    outputSchema: anyObject("The summary as data: revision, steps, open findings, failed verifications, deviations, requirements, decisions, branch, PR"),
    run(call) {
      call.env.seen.markCurrent(call.plan.sessionId, call.binder.events());
      return buildStatus(call.binder);
    },
  }),

  binderTool(env, {
    name: "binder_read_plan",
    label: "Binder: read plan",
    description: "Read the current plan document, paged like read.",
    parameters: Type.Object({
      offset: Type.Optional(Type.Integer({ minimum: 1 })),
      limit: Type.Optional(Type.Integer({ minimum: 1 })),
    }),
    display: {
      call: (a, p) =>
        a.offset === undefined && a.limit === undefined
          ? undefined
          : p.fg("muted", [a.offset === undefined ? undefined : `from line ${a.offset}`, a.limit === undefined ? undefined : `${a.limit} lines`].filter(Boolean).join(" · ")),
    },
    outputSchema: Type.Object({
      document: Type.String({ description: "The lines of this page" }),
      revision: Type.Integer(),
      range: Type.Object({ start: Type.Integer(), end: Type.Integer() }, { description: "The lines of this page" }),
      total_lines: Type.Integer(),
      steps: Type.Array(Type.Object({ n: Type.Integer(), title: Type.String(), status: Type.String(), start: Type.Integer(), end: Type.Integer() })),
    }),
    run: (call, p) => readPlan(call.plan, { offset: p.offset, limit: p.limit }),
  }),

  binderTool(env, {
    name: "binder_get",
    label: "Binder: get",
    description:
      'Read one binder item in full: text, state, updates, artifacts. With id "report": the whole binder as one Markdown report, without the plan text. Not capped: it can be 20–50 KB.',
    parameters: Type.Object({ id: Type.String({ description: 'An item id, or "report"' }) }),
    display: { call: (a, p) => (typeof a.id === "string" ? p.fg("accent", a.id) : undefined) },
    outputSchema: anyObject("The event, its state, updates and artifacts; or the report as data"),
    run(call, p) {
      const id = typeof p.id === "string" ? p.id.trim() : "";
      if (id === "report") return buildReport(call.binder);
      if (idKind(id) === undefined) throw new BinderError(`"${id}" is not a binder id: ids start with pln_, fnd_, ver_, rec_, upd_ or met_; or use "report"`);
      const found = getItem(call.binder, id);
      if (!found) throw new BinderError(`${id} is not in this binder`);
      return found;
    },
  }),
];
