import { Type } from "typebox";
import { deriveCached } from "../derive.ts";
import { updateStep } from "../plan.ts";
import type { ToolEnv } from "./context.ts";
import { updateCall } from "./render.ts";
import { CommitField, binderTool, stringEnum } from "./shared.ts";

export const stepTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_update_step",
    label: "Binder: update step",
    description: "Change a step's status: start, resolve (done), block, cancel or reopen (to pending).",
    promptGuidelines: [
      "When a step or finding waits on something you can't do or decide, `block` it with a `note` saying what (binder_update_step, binder_update_finding); if it waits for the user, also ask them.",
    ],
    parameters: Type.Object({
      step: Type.Integer(),
      action: stringEnum(["start", "resolve", "block", "cancel", "reopen"] as const),
      note: Type.Optional(Type.String({ description: "Required for block and cancel" })),
      commit: CommitField,
    }),
    outputSchema: Type.Object({ id: Type.String({ description: "The id of the update" }) }),
    display: {
      call: (a, p) => updateCall(a.step === undefined ? undefined : `step ${a.step}`, a.action, a.note, p),
      result: (r, p) => (typeof r.view?.title === "string" ? p.fg("muted", r.view.title) : undefined),
    },
    run(call, p) {
      const out = updateStep(call.plan, p);
      const title = deriveCached(call.binder.events()).currentSteps.find((s) => s.n === p.step)?.title;
      return title === undefined ? out : { ...out, view: { title } };
    },
  }),
];
