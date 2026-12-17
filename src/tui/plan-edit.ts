import { generateDiffString } from "@earendil-works/pi-coding-agent";
import { derive } from "../derive.ts";
import type { StepRun } from "../derive.ts";
import { NO_PLAN, SeenRevisions, setPlan, statusLabel } from "../plan.ts";
import { BinderError } from "../store.ts";
import type { Call } from "../tools/index.ts";

/** Editing the plan in `/binder`: the revision the user's edit becomes, and the message that tells the agent. */

/** The diff in the message is cut off above this many bytes: the message then says to read the plan. */
export const DIFF_CAP = 4096;

/** The Markdown as the comparison sees it: line ends and trailing white space do not count (editors add a final newline). */
export const normalizePlan = (text: string): string => text.replace(/\r\n/g, "\n").replace(/\s+$/, "");

/** The text that is stored for an edit: line ends and trailing white space cleaned, with the final newline the previous revision had (else the diff shows the last line as changed). */
export function storedPlanText(text: string, previous: string): string {
  const body = text.replace(/\r\n/g, "\n").trimEnd();
  return body !== "" && previous.endsWith("\n") ? `${body}\n` : body;
}

/** The `binder-plan-edited` content. `steps` are the current ones: the edit does not change them or their statuses. */
export function planEditedText(before: string, after: string, steps: readonly StepRun[]): string {
  const diff = generateDiffString(before, after).diff;
  const lines = ["The user edited the plan."];
  if (Buffer.byteLength(diff, "utf8") > DIFF_CAP) lines.push("The diff is too large to show here: read the plan with binder_get_plan.");
  else lines.push("Diff:", diff);
  lines.push(
    steps.length > 0 ? `Steps (unchanged): ${steps.map((s) => `${s.n} ${s.title} · ${statusLabel(s.status)}`).join("  ")}` : "Steps: none.",
    "If the steps no longer match the plan, call binder_set_plan without markdown, with the new steps.",
    "Check whether any step status is now wrong and fix it with binder_update_step.",
    "If you keep a copy of the plan in a file, update it.",
  );
  return lines.join("\n");
}

export const HUMAN = { kind: "human", name: "User" } as const;

export interface StoredEdit {
  revision: number;
  /** The `binder-plan-edited` content that was sent. */
  message: string;
}

/**
 * Stores the user's Markdown as the next revision of the session's own plan, with the current steps, written by the user.
 * The stale-plan check is for the agent's writes, so it is not applied here (a throwaway `SeenRevisions` has no entry for
 * the session). Sends the message. The session's last seen revision does not move now: the agent has not got the message
 * yet, so `before_agent_start` marks it (`env.planEdited`) when the message goes out with the next prompt; until then the
 * agent's own `binder_set_plan` is rejected once. Returns undefined when the text is the current one, so nothing was stored.
 */
export function storeHumanPlan(call: Call, markdown: string, send: (customType: string, content: string) => void): StoredEdit | undefined {
  const previous = derive(call.binder.events()).revisions.at(-1);
  if (!previous) throw new BinderError(NO_PLAN);
  if (normalizePlan(previous.markdown) === normalizePlan(markdown)) return undefined;
  const sessionId = call.plan.sessionId;
  const wroteBefore = call.env.wrote.has(sessionId);
  try {
    setPlan({ ...call.plan, seen: new SeenRevisions() }, { markdown: storedPlanText(markdown, previous.markdown), author: HUMAN });
  } finally {
    // The user's edit is not the agent's write: it must not make the open-items message come.
    if (!wroteBefore) call.env.wrote.delete(sessionId);
  }
  const d = derive(call.binder.events());
  const revision = d.revisions.at(-1)!;
  if (revision.revision === previous.revision) return undefined;
  const message = planEditedText(previous.markdown, revision.markdown, d.currentSteps);
  send("binder-plan-edited", message);
  call.env.planEdited.add(sessionId);
  return { revision: revision.revision, message };
}
