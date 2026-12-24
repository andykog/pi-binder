import { deriveCached } from "../derive.ts";
import type { StepRun } from "../derive.ts";
import { diffText } from "../diff.ts";
import { fromDoc, renumberedText, toDoc } from "../plan-doc.ts";
import type { ParsedDoc, Renumbered } from "../plan-doc.ts";
import { joinNumbers, NO_PLAN, SeenRevisions, statusLabel, storeParsedPlan } from "../plan.ts";
import { BinderError } from "../store.ts";
import type { Call } from "../tools/index.ts";
import { authorLabel } from "./style.ts";

/** Editing the plan in `/binder`: the revision the user's edit becomes, and the message that tells the agent. */

/** The diff in the message is cut off above this many bytes: the message then says to read the plan. */
export const DIFF_CAP = 4096;

/** The Markdown as the comparison sees it: line ends and trailing white space do not count (editors add a final newline). */
export const normalizePlan = (text: string): string => text.replace(/\r\n/g, "\n").replace(/\s+$/, "");

/**
 * The `binder-plan-edited` content: the diff of the plan documents (Markdown and steps), the steps after the edit with their
 * statuses, and the steps that the edit reset.
 */
export function planEditedText(before: string, after: string, steps: readonly StepRun[], reset: readonly number[] = [], intro = "The user edited the plan."): string {
  const diff = diffText(before, after);
  const lines = [intro];
  if (Buffer.byteLength(diff, "utf8") > DIFF_CAP) lines.push("The diff is too large to show here: read the plan with binder_read_plan.");
  else lines.push("Diff:", diff);
  lines.push(steps.length > 0 ? `Steps: ${steps.map((s) => `${s.n} ${s.title} · ${statusLabel(s.status)}`).join("  ")}` : "Steps: none.");
  if (reset.length > 0) lines.push(`${reset.length === 1 ? "Step" : "Steps"} ${joinNumbers(reset)} ${reset.length === 1 ? "was" : "were"} reset to pending because the user changed ${reset.length === 1 ? "its title" : "their titles"}.`);
  lines.push(
    "If the steps no longer match the plan, change them with binder_edit_plan.",
    "Check whether any step status is now wrong and fix it with binder_update_step.",
    "If you keep a copy of the plan in a file, update it.",
  );
  return lines.join("\n");
}

/** What became of an edited plan document. Only `saved` changed the binder. */
export type EditResult =
  | { status: "saved"; revision: number; /** `Saved as revision 3.` and what else the user should know. */ note: string }
  /** The plan has this text already. */
  | { status: "unchanged"; revision: number }
  /** The document can't be read: which line, and what is wrong there. */
  | { status: "invalid"; error: string }
  /** The plan has a newer revision than the one that was edited. To replace it, save again with `from` set to it. */
  | { status: "conflict"; revision: number; question: string };

/**
 * Saves the user's edit of the plan document: the one way for all viewers. `from` is the revision that the edit started from, or a
 * newer one that the user agreed to replace. Throws when the binder has no plan or can't be written.
 */
export function savePlanEdit(call: Call, edit: { text: string; from: number }, send: (customType: string, content: string) => void): EditResult {
  const latest = deriveCached(call.binder.events()).revisions.at(-1);
  if (!latest) throw new BinderError("The binder has no plan.");
  const parsed = fromDoc(edit.text, latest);
  if ("error" in parsed) return { status: "invalid", error: parsed.error };
  if (normalizePlan(toDoc(parsed.markdown, parsed.steps)) === normalizePlan(toDoc(latest.markdown, latest.steps))) return { status: "unchanged", revision: latest.revision };
  if (latest.revision !== edit.from) {
    return {
      status: "conflict",
      revision: latest.revision,
      question: `The plan changed while you edited (revision ${latest.revision} by ${authorLabel(latest.event)}). Save yours as revision ${latest.revision + 1} anyway? It replaces the plan text and the steps.`,
    };
  }
  const stored = storeHumanPlan(call, parsed, send);
  if (!stored) return { status: "unchanged", revision: latest.revision };
  return { status: "saved", revision: stored.revision, note: [`Saved as revision ${stored.revision}.`, ...renumberedText(stored.renumbered)].join(" ") };
}

export const HUMAN = { kind: "human", name: "User" } as const;

export interface StoredEdit {
  revision: number;
  /** The `binder-plan-edited` content that was sent. */
  message: string;
  /** Steps whose number another step of the file already had, with the free number they got. */
  renumbered: Renumbered[];
}

/**
 * Stores the user's edited plan (Markdown and steps, from `fromDoc`) as the next revision of the session's own plan, written
 * by the user. Step statuses are not part of the edit: steps that continue keep theirs.
 * The stale-plan check is for the agent's writes, so it is not applied here (a throwaway `SeenRevisions` has no entry for
 * the session). Sends the message. The session's last seen revision does not move now: the agent has not got the message
 * yet, so `before_agent_start` marks it (`env.planEdited`) when the message goes out with the next prompt; until then the
 * agent's own `binder_write_plan` is rejected once. Returns undefined when the text is the current one, so nothing was stored.
 */
export function storeHumanPlan(call: Call, plan: Exclude<ParsedDoc, { error: string }>, send: (customType: string, content: string) => void, intro?: string): StoredEdit | undefined {
  const previous = deriveCached(call.binder.events()).revisions.at(-1);
  if (!previous) throw new BinderError(NO_PLAN);
  const sessionId = call.plan.sessionId;
  const wroteBefore = call.env.wrote.has(sessionId);
  let reset: number[];
  try {
    ({ reset } = storeParsedPlan({ ...call.plan, seen: new SeenRevisions() }, plan, HUMAN).data);
  } finally {
    // The user's edit is not the agent's write: it must not make the open-items message come.
    if (!wroteBefore) call.env.wrote.delete(sessionId);
  }
  const d = deriveCached(call.binder.events());
  const revision = d.revisions.at(-1)!;
  if (revision.revision === previous.revision) return undefined;
  const message = planEditedText(toDoc(previous.markdown, previous.steps), toDoc(revision.markdown, revision.steps), d.currentSteps, reset, intro);
  send("binder-plan-edited", message);
  call.env.planEdited.add(sessionId);
  return { revision: revision.revision, message, renumbered: plan.renumbered };
}
