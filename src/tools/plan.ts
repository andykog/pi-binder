import { generateDiffString } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { deriveCached } from "../derive.ts";
import { copyPlan, describeNumbers, editPlan, writePlan } from "../plan.ts";
import type { PlanResult } from "../plan.ts";
import { toDoc } from "../plan-doc.ts";
import { BinderError } from "../store.ts";
import type { Palette } from "../tui/style.ts";
import type { Call, ToolEnv } from "./context.ts";
import { clip, planTitle } from "./format.ts";
import { count, planDiff } from "./render.ts";
import type { ResultView } from "./render.ts";
import { binderTool } from "./shared.ts";
import type { ToolOutput } from "./shared.ts";
import { isBlank } from "./validate.ts";

const RenumberedSchema = Type.Array(Type.Object({ from: Type.Integer(), to: Type.Integer(), title: Type.String() }), {
  description: "Steps whose number another step already had, with the free number they got",
});

/** The plan document of the latest revision, undefined without a plan. */
function currentDocText(call: Call): string | undefined {
  const rev = deriveCached(call.binder.events()).revisions.at(-1);
  return rev ? toDoc(rev.markdown, rev.steps) : undefined;
}

/** Runs a plan write and keeps the diff of the plan document for the chat (`view.diff`; `created` for the first plan). */
function withDiff<T>(call: Call, write: () => PlanResult<T>): ToolOutput {
  const before = currentDocText(call);
  const out = write();
  const after = currentDocText(call) ?? "";
  const diff = before === after ? "" : generateDiffString(before ?? "", after).diff;
  return { ...out, view: { diff, created: before === undefined } };
}

const STEP_MARKER = /^<!--\[\s*step\s+\d+\s*\]-->\s*$/gm;

/** `"Title" · 3 steps` of a plan document, while it streams in. */
function docSummary(markdown: unknown, p: Palette): string | undefined {
  if (typeof markdown !== "string" || markdown.trim() === "") return undefined;
  const steps = markdown.match(STEP_MARKER)?.length ?? 0;
  return `${p.fg("accent", clip(planTitle(markdown), 60))}${p.fg("muted", ` · ${steps} ${steps === 1 ? "step" : "steps"}`)}`;
}

/** What a plan write changed besides the text: resets, lost descriptions, new numbers. Then the diff. */
function planResult(r: ResultView, p: Palette): string | undefined {
  const lines: string[] = [];
  const reset: number[] = r.data.reset ?? [];
  const cleared: number[] = r.data.cleared ?? [];
  const renumbered: { from: number; to: number; title: string }[] = r.data.renumbered ?? [];
  if (reset.length > 0) lines.push(p.fg("warning", `${reset.length === 1 ? "Step" : "Steps"} ${describeNumbers(reset)} reset to pending: title changed`));
  if (cleared.length > 0) lines.push(p.fg("muted", `${cleared.length === 1 ? "Step" : "Steps"} ${describeNumbers(cleared)} lost the description`));
  for (const x of renumbered) lines.push(p.fg("warning", `Step ${x.from} renumbered to ${x.to}: ${clip(x.title, 60)}`));
  const diff = planDiff(r.view, r, p);
  // Stored before the chat view existed: the text says what happened.
  if (diff === undefined) return r.text ? p.fg("toolOutput", r.text.split("\n")[0]!) : undefined;
  return [...lines, diff].join("\n");
}

export const planTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_write_plan",
    label: "Binder: write plan",
    description:
      "Write or replace the whole plan as one Markdown document: plan text, then step blocks (one of them may be empty). Example:\n```markdown\n# Title\n\nGoal, context, decisions\n\n<!--[ step 1 ]-->\n## Step 1: Implement A\n\nWhat it covers, when it is done\n\n<!--[ step 2 ]-->\n## Step 2: Implement B\n```\nKeep existing step numbers; give new steps unused ones. Statuses are not in the document.\nTo continue another session's work, pass copy_from_session_id instead of markdown: it copies that binder's plan and step statuses.",
    promptGuidelines: [
      "When you make or get a plan with several steps, save it with binder_write_plan. Resolve each step with binder_update_step when done.",
    ],
    parameters: Type.Object({
      markdown: Type.Optional(Type.String()),
      copy_from_session_id: Type.Optional(Type.String({ description: "Any session of the other binder (id or unique prefix)" })),
    }),
    outputSchema: Type.Object({
      reset: Type.Optional(Type.Array(Type.Integer(), { description: "Steps reset to pending because their titles changed" })),
      cleared: Type.Optional(Type.Array(Type.Integer(), { description: "Steps that lost a description" })),
      renumbered: Type.Optional(RenumberedSchema),
      steps: Type.Optional(
        Type.Array(Type.Object({ n: Type.Integer(), title: Type.String(), status: Type.String() }), { description: "With copy_from_session_id: the copied steps" }),
      ),
    }),
    display: {
      call: (a, p) => (typeof a.copy_from_session_id === "string" ? p.fg("muted", `copy from ${a.copy_from_session_id}`) : docSummary(a.markdown, p)),
      // A copy shows its steps with their statuses: the text lists them.
      result: (r, p) => (r.args.copy_from_session_id ? r.text.split("\n").map((l) => p.fg("toolOutput", l)).join("\n") : planResult(r, p)),
    },
    run(call, p) {
      const copy = !isBlank(p.copy_from_session_id);
      if (copy === (p.markdown !== undefined)) {
        throw new BinderError("pass exactly one of markdown (the plan document) and copy_from_session_id (to copy another session's plan)");
      }
      return copy ? copyPlan(call.plan, { session_id: p.copy_from_session_id! }, call.lookup) : withDiff(call, () => writePlan(call.plan, { markdown: p.markdown! }));
    },
  }),

  binderTool(env, {
    name: "binder_edit_plan",
    label: "Binder: edit plan",
    description:
      "Change part of the plan with exact text replacements in the plan document (as binder_read_plan shows it). Each old_text must be unique; edits must not overlap.",
    parameters: Type.Object({
      edits: Type.Array(Type.Object({ old_text: Type.String(), new_text: Type.String() })),
    }),
    outputSchema: Type.Object({
      reset: Type.Array(Type.Integer(), { description: "Steps reset to pending because their titles changed" }),
      cleared: Type.Array(Type.Integer(), { description: "Steps that lost a description" }),
      renumbered: RenumberedSchema,
      revision: Type.Integer(),
      steps: Type.Array(Type.Object({ n: Type.Integer(), title: Type.String(), start: Type.Integer(), end: Type.Integer() }), {
        description: "Steps the edit added or changed, with their line ranges in the new document",
      }),
    }),
    display: { call: (a, p) => count(a.edits, "edit", p), result: planResult },
    run: (call, p) => withDiff(call, () => editPlan(call.plan, { edits: p.edits })),
  }),
];
