import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { StepState } from "../derive.ts";
import type { BinderFacts } from "./model.ts";

/** Icons, words and colors of states, records and actions: the same in Pi's viewer and in OpenCode's. */

/** How a step status looks, here and on the Plan tab. */
export const STATUS: Record<StepState, { icon: string; color: ThemeColor; text: string }> = {
  pending: { icon: "○", color: "muted", text: "pending" },
  in_progress: { icon: "●", color: "warning", text: "in progress" },
  done: { icon: "✓", color: "success", text: "done" },
  blocked: { icon: "⊘", color: "warning", text: "blocked" },
  cancelled: { icon: "✕", color: "dim", text: "cancelled" },
};

export const VERIFICATION: Record<string, { icon: string; color: ThemeColor }> = {
  pass: { icon: "✓", color: "success" },
  fail: { icon: "✗", color: "error" },
  blocked: { icon: "⊘", color: "warning" },
};

export const STATE_COLORS: Record<string, ThemeColor> = {
  open: "warning",
  blocked: "error",
  resolved: "success",
  cancelled: "dim",
  replaced: "dim",
  pass: "success",
  fail: "error",
};

export const RECORDS: Record<string, { icon: string; color: ThemeColor; label: string }> = {
  requirement: { icon: "◆", color: "accent", label: "Requirement" },
  decision: { icon: "◈", color: "accent", label: "Decision" },
  note: { icon: "·", color: "muted", label: "Note" },
  deviation: { icon: "⇄", color: "warning", label: "Deviation" },
  pr: { icon: "↗", color: "accent", label: "PR" },
};

export const ACTIONS: Record<string, { verb: string; step: string; icon: string; color: ThemeColor }> = {
  start: { verb: "Started", step: "started", icon: "●", color: "warning" },
  resolve: { verb: "Resolved", step: "done", icon: "✓", color: "success" },
  block: { verb: "Blocked", step: "blocked", icon: "⊘", color: "warning" },
  cancel: { verb: "Cancelled", step: "cancelled", icon: "✕", color: "dim" },
  reopen: { verb: "Reopened", step: "reopened", icon: "↺", color: "warning" },
  reply: { verb: "Reply on", step: "reply", icon: "↩", color: "muted" },
};

/** The mark of each kind of step change in a plan revision. */
export const CHANGE_GLYPHS = { added: "+", removed: "−", reset: "↻", description: "~" } as const;

export interface Slot {
  text: string;
  color: ThemeColor;
}

/** The status slots of a binder: plan, steps, open findings, failed checks, records. An empty text leaves a slot blank. */
export function statusSlots(b: BinderFacts): Slot[] {
  // `◐` (partly done) instead of the Steps tab's `●`: the icon sums up the plan, not one step.
  const step = b.stepsState && (b.stepsState === "in_progress" ? { ...STATUS.in_progress, icon: "◐" } : STATUS[b.stepsState]);
  return [
    b.hasPlan ? { text: "▤", color: "mdHeading" } : { text: "·", color: "dim" },
    step ? { text: `${step.icon} ${b.stepsDone}/${b.stepsTotal}`, color: step.color } : { text: "", color: "dim" },
    { text: b.openFindings > 0 ? `!${b.openFindings}` : "", color: "warning" },
    { text: b.failedChecks > 0 ? `✗${b.failedChecks}` : "", color: "error" },
    { text: b.records > 0 ? `≡${b.records}` : "", color: "dim" },
  ];
}
