import { Type } from "typebox";
import { copyPlan, editPlan, writePlan } from "../plan.ts";
import { BinderError } from "../store.ts";
import type { ToolEnv } from "./context.ts";
import { binderTool } from "./shared.ts";
import { isBlank } from "./validate.ts";

const RenumberedSchema = Type.Array(Type.Object({ from: Type.Integer(), to: Type.Integer(), title: Type.String() }), {
  description: "Steps whose number another step already had, with the free number they got",
});

export const planTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_write_plan",
    label: "Binder: write plan",
    description:
      "Write or replace the whole plan as one Markdown document: plan text, then step blocks (one of them may be empty). Example:\n```markdown\n# Title\n\nGoal, context, decisions\n\n<!--[ step 1 ]-->\n## Step 1: Implement A\n\nWhat it covers, when it is done\n\n<!--[ step 2 ]-->\n## Step 2: Implement B\n```\nKeep existing step numbers; give new steps unused ones. Statuses are not in the document.\nTo continue another session's work, pass copy_from_session_id instead of markdown: it copies that binder's plan and step statuses.",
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
    run(call, p) {
      const copy = !isBlank(p.copy_from_session_id);
      if (copy === (p.markdown !== undefined)) {
        throw new BinderError("pass exactly one of markdown (the plan document) and copy_from_session_id (to copy another session's plan)");
      }
      return copy ? copyPlan(call.plan, { session_id: p.copy_from_session_id! }, call.lookup) : writePlan(call.plan, { markdown: p.markdown! });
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
    run: (call, p) => editPlan(call.plan, { edits: p.edits }),
  }),
];
