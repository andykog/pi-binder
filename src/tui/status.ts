import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { deriveCached } from "../derive.ts";
import type { BinderEvent } from "../store.ts";
import { tryCall } from "../tools/index.ts";
import type { ToolEnv, ToolHost } from "../tools/index.ts";
import { factsOf } from "./model.ts";
import type { BinderFacts } from "./model.ts";
import { STATUS } from "./steps.ts";
import type { Palette } from "./style.ts";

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

/**
 * The binder's part of Pi's footer: `◐ 3/5 !2 ✗1 #36` (steps, open findings, failed checks, PR), with the glyphs of the
 * list's STATUS column. `undefined` when there is nothing to show (no binder yet, or none of these).
 */
export function footerStatus(p: Palette, events: readonly BinderEvent[]): string | undefined {
  if (events.length === 0) return undefined;
  const facts = factsOf(deriveCached(events));
  // The plan (`▤`) and the records (`≡N`) are left out: the steps show there is a plan, and records need no action.
  const [, steps, findings, failed] = statusSlots(facts);
  const parts = [steps!, findings!, failed!].filter((s) => s.text !== "").map((s) => p.fg(s.color, s.text));
  if (facts.prNumber !== undefined) parts.push(p.fg("accent", `#${facts.prNumber}`));
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** The key of the binder's part of Pi's footer (`ctx.ui.setStatus`). */
export const FOOTER_STATUS_KEY = "binder";

/** What the footer status uses of Pi's context: `setStatus` and the theme, missing in tests and fake hosts. */
export type StatusHost = ToolHost & {
  hasUI?: boolean;
  ui?: (ToolHost["ui"] & { setStatus?(key: string, text: string | undefined): void; theme?: Palette }) | undefined;
};

/** Sets the footer status to the binder as it is now, or clears it: no binder yet, no session file, or `footerStatus: false`. */
export function refreshFooterStatus(env: ToolEnv, host: StatusHost): void {
  const ui = host.ui;
  if (!host.hasUI || !ui?.setStatus || !ui.theme) return;
  const call = env.config().config.footerStatus ? tryCall(env, host) : undefined;
  ui.setStatus(FOOTER_STATUS_KEY, call && footerStatus(ui.theme, call.binder.events()));
}
