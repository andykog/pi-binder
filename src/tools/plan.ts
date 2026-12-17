import { Type } from "typebox";
import { copyPlan, setPlan } from "../plan.ts";
import type { ToolEnv } from "./context.ts";
import { AuthorField, binderTool } from "./shared.ts";
import { checkAuthor } from "./validate.ts";

export const planTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_set_plan",
    label: "Binder: set plan",
    description:
      "Write or change the plan of this binder: the full Markdown and/or the full list of numbered steps. Leave out what didn't change. The first call needs at least one of them. Returns what to do next (steps that were reset, descriptions that were removed).",
    promptSnippet: "Write or change the plan (Markdown and/or numbered steps) in the binder",
    promptGuidelines: [
      "Call binder_set_plan each time you write or change a plan, with the full Markdown and/or the full list of numbered steps. Leave out what didn't change.",
      "When you change a plan with binder_set_plan, keep the numbers of existing steps and give new steps unused numbers.",
      "Give a step a `description` in binder_set_plan when the plan has no Markdown, or for a line or two of scope.",
      "When the remaining plan is wrong, call binder_set_plan.",
    ],
    parameters: Type.Object({
      steps: Type.Optional(
        Type.Array(
          Type.Object({
            n: Type.Integer({ description: "Step number: keep the numbers of existing steps, give new steps unused numbers" }),
            title: Type.String({ description: "One line" }),
            description: Type.Optional(Type.String({ description: "Markdown: what the step covers and when it is done" })),
          }),
          { description: "The full list in plan order, or [] for none; leave out to keep the current steps; a step without description has none" },
        ),
      ),
      markdown: Type.Optional(Type.String({ description: "The full plan, any structure, or \"\" for none; leave out to keep the current text" })),
      author: AuthorField,
    }),
    outputSchema: Type.Object({
      reset: Type.Array(Type.Integer(), { description: "Steps reset to pending because their titles changed" }),
      cleared: Type.Array(Type.Integer(), { description: "Steps that lost a description" }),
    }),
    run: (call, p) => setPlan(call.plan, { steps: p.steps, markdown: p.markdown, author: checkAuthor(p.author) }),
  }),

  binderTool(env, {
    name: "binder_copy_plan",
    label: "Binder: copy plan",
    description:
      "Copy the current plan of another session's binder into this binder, to continue its work here. Steps that were done there are marked with their status. The other binder is not changed. Returns the copied steps with their statuses.",
    promptSnippet: "Copy the plan of another session's binder into this binder",
    promptGuidelines: ["When the user asks to continue a plan or work from another session, call binder_copy_plan."],
    parameters: Type.Object({
      session_id: Type.String({ description: "Any session of the source binder: a full id or a unique prefix" }),
      author: AuthorField,
    }),
    outputSchema: Type.Object({
      steps: Type.Array(Type.Object({ n: Type.Integer(), title: Type.String(), status: Type.String() })),
    }),
    run: (call, p) => copyPlan(call.plan, { session_id: p.session_id, author: checkAuthor(p.author) }, call.lookup),
  }),
];
