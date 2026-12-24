import { Type } from "typebox";
import { deriveCached } from "../derive.ts";
import type { Binder } from "../store.ts";
import type { PiTools } from "./context.ts";
import { defineTool } from "./shared.ts";

/** The tools that `binder_enable` turns on: all binder tools but itself. */
export const BINDER_TOOL_NAMES = [
  "binder_write_plan",
  "binder_edit_plan",
  "binder_update_step",
  "binder_add_findings",
  "binder_update_finding",
  "binder_add_verifications",
  "binder_add_records",
  "binder_cancel",
  "binder_status",
  "binder_read_plan",
  "binder_get",
] as const;

/**
 * Adds the binder tools to the active set and takes `binder_enable` out of it: it has nothing left to do, and its text would cost
 * prompt space. Returns true when the tools were all on already.
 */
export function enableBinderTools(pi: PiTools): boolean {
  const active = pi.getActiveTools();
  const missing = BINDER_TOOL_NAMES.filter((name) => !active.includes(name));
  if (missing.length > 0 || active.includes("binder_enable")) pi.setActiveTools([...active.filter((name) => name !== "binder_enable"), ...missing]);
  return missing.length === 0;
}

/** The state of the binder and the next step, as `binder_enable` tells it. */
export function enableState(binder: Binder): { text: string; data: Record<string, unknown> } {
  const events = binder.events();
  if (events.length === 0) {
    return { text: "No binder yet; it starts with the first write. If you have a plan, record it with binder_write_plan.", data: { binder: "none" } };
  }
  const d = deriveCached(events);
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

/** `binder_enable` turns tools on in Pi; OpenCode has nothing like it, there the binder tools are always on. */
export const enableTool = (pi: PiTools) =>
  defineTool({
    name: "binder_enable",
    label: "Binder: enable",
    description: "Turn on the binder tools. They appear on the next model request.",
    promptSnippet: "Turn on the binder tools when the user or a skill asks to add a plan or work in the binder.",
    parameters: Type.Object({}),
    outputSchema: Type.Object({ already_enabled: Type.Boolean(), binder: Type.String() }, { additionalProperties: true }),
    run(call) {
      const already = enableBinderTools(pi);
      const state = enableState(call.binder);
      return {
        text: `${already ? "Binder tools are already enabled." : "Binder tools enabled."} ${state.text}`,
        data: { already_enabled: already, ...state.data },
      };
    },
  });
