import { Type } from "typebox";
import { derive } from "../derive.ts";
import type { Binder } from "../store.ts";
import type { ToolEnv } from "./context.ts";
import { binderTool } from "./shared.ts";

/** The fourteen tools that `binder_enable` turns on. */
export const BINDER_TOOL_NAMES = [
  "binder_set_plan",
  "binder_copy_plan",
  "binder_update_step",
  "binder_add_findings",
  "binder_update_finding",
  "binder_add_verifications",
  "binder_update_verification",
  "binder_add_records",
  "binder_update_record",
  "binder_set_meta",
  "binder_status",
  "binder_get_plan",
  "binder_get",
  "binder_get_report",
] as const;

/** Adds the binder tools to the active set. Returns true when they were all on already. */
export function enableBinderTools(pi: ToolEnv["pi"]): boolean {
  const active = pi.getActiveTools();
  const missing = BINDER_TOOL_NAMES.filter((name) => !active.includes(name));
  if (missing.length === 0) return true;
  pi.setActiveTools([...active, ...missing]);
  return false;
}

/** The state of the binder and the next step, as `binder_enable` tells it. */
export function enableState(binder: Binder): { text: string; data: Record<string, unknown> } {
  const events = binder.events();
  if (events.length === 0) {
    return { text: "No binder yet; it starts with the first write. If you have a plan, record it with binder_set_plan.", data: { binder: "none" } };
  }
  const d = derive(events);
  const current = d.revisions.at(-1);
  if (!current) return { text: "The binder has no plan.", data: { binder: "no_plan" } };
  const open = d.findings.filter((f) => f.state === "open").length;
  const done = d.currentSteps.filter((s) => s.status === "done").length;
  const total = d.currentSteps.length;
  const steps = total === 0 ? "no steps" : `steps ${done}/${total} done`;
  return {
    text: `Plan revision ${current.revision}, ${steps}, ${open} ${open === 1 ? "finding" : "findings"} open. Read binder_status before you continue.`,
    data: { binder: "plan", revision: current.revision, steps_done: done, steps_total: total, findings_open: open },
  };
}

export const enableTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_enable",
    label: "Binder: enable",
    description: "Turn on the binder tools (plan, steps, findings, verifications, records, status). They appear on the next model request.",
    promptSnippet: "Turn on the binder tools when the user or a skill asks to record a plan or work in the binder.",
    parameters: Type.Object({}),
    outputSchema: Type.Object({ already_enabled: Type.Boolean(), binder: Type.String() }, { additionalProperties: true }),
    run(call) {
      const already = enableBinderTools(call.env.pi);
      const state = enableState(call.binder);
      return {
        text: `${already ? "Binder tools are already enabled." : "Binder tools enabled."} ${state.text}`,
        data: { already_enabled: already, ...state.data },
      };
    },
  }),
];
