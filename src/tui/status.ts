import { deriveCached } from "../derive.ts";
import type { BinderEvent } from "../store.ts";
import { tryCall } from "../tools/index.ts";
import type { ToolEnv, ToolHost } from "../tools/index.ts";
import { factsOf } from "../view/model.ts";
import { statusSlots } from "../view/labels.ts";
import type { Palette } from "../view/style.ts";

/**
 * The binder's part of Pi's footer: `◐ 3/5 !2 ✗1 #36` (steps, open findings, failed checks, PR), with the glyphs of the
 * list's STATUS column. `undefined` when there is nothing to show (no binder yet, or none of these).
 */
function footerStatus(p: Palette, events: readonly BinderEvent[]): string | undefined {
  if (events.length === 0) return undefined;
  const facts = factsOf(deriveCached(events));
  // The plan (`▤`) and the records (`≡N`) are left out: the steps show there is a plan, and records need no action.
  const [, steps, findings, failed] = statusSlots(facts);
  const parts = [steps!, findings!, failed!].filter((s) => s.text !== "").map((s) => p.fg(s.color, s.text));
  if (facts.prNumber !== undefined) parts.push(p.fg("accent", `#${facts.prNumber}`));
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** The key of the binder's part of Pi's footer (`ctx.ui.setStatus`). */
const FOOTER_STATUS_KEY = "binder";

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
