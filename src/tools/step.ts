import { Type } from "typebox";
import { updateStep } from "../plan.ts";
import type { ToolEnv } from "./context.ts";
import { AuthorField, CommitField, binderTool, stringEnum } from "./shared.ts";
import { checkAuthor } from "./validate.ts";

export const stepTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_update_step",
    label: "Binder: update step",
    description: "Change the status of one step of the current plan: start, resolve (done), block, cancel or reopen (back to pending). Returns Saved.",
    promptSnippet: "Change the status of a plan step (start, resolve, block, cancel, reopen)",
    promptGuidelines: [
      "When a step or finding needs something you can't do or decide, `block` it with a `note` that says what (binder_update_step, binder_update_finding). When it waits for the user, also ask the user in your reply. When the answer comes, `start` the step again, or `resolve` or `cancel` the finding.",
    ],
    parameters: Type.Object({
      step: Type.Integer({ description: "A step number of the current plan" }),
      action: stringEnum(["start", "resolve", "block", "cancel", "reopen"] as const),
      note: Type.Optional(Type.String({ description: "Needed for block and cancel: what it waits for, or why" })),
      commit: CommitField,
      author: AuthorField,
    }),
    outputSchema: Type.Object({ id: Type.String({ description: "The id of the update" }) }),
    run: (call, p) => updateStep(call.plan, { ...p, author: checkAuthor(p.author) }),
  }),
];
