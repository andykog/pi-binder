import { deriveCached } from "../derive.ts";
import { toDoc } from "../plan-doc.ts";
import { currentRevision } from "../plan.ts";
import type { BinderEvent } from "../store.ts";
import type { Call } from "../tools/index.ts";
import { buildStatus } from "../tools/read.ts";
import { planEditedText } from "../view/plan-edit.ts";

/** A message that goes into the history before a model step. `description` is what the user sees of it in the chat. */
export interface StepMessage {
  text: string;
  description: string;
}

/**
 * What the agent is told without asking, as Pi's hooks do (`src/hooks.ts`): the binder status after a resume or a compaction, and the
 * user's plan edits. OpenCode has one place for all of it: a hook before each model step.
 */
export class StepMessages {
  /**
   * The plan revision up to which each session was told of the user's edits. A session is in it from its first step in this process on.
   * This is not `env.seen`: that moves with a rejected write and with `binder_status`, which don't show what the user changed.
   */
  private readonly told = new Map<string, number>();
  private readonly compacted = new Set<string>();

  /** The session is about to be compacted: its next step carries the status. */
  compacting(sessionID: string): void {
    this.compacted.add(sessionID);
  }

  /** The messages for the session's next step. The plan counts as seen by the session after a message. */
  next(call: Call): StepMessage[] {
    const { sessionId, isChild } = call.session;
    const { seen } = call.env;
    const events = call.binder.events();
    const first = !this.told.has(sessionId);
    const told = this.told.get(sessionId) ?? revisionAtLastWrite(events, sessionId);
    this.told.set(sessionId, currentRevision(events));
    const compacted = this.compacted.delete(sessionId);
    // A subagent that just started has not resumed anything, although its root's binder is there.
    const resumed = first && (!isChild || events.some((e) => e.session === sessionId));

    const messages: StepMessage[] = [];
    if ((compacted || resumed) && events.length > 0) messages.push({ text: buildStatus(call.binder).text, description: "Binder status" });
    // The user edits the plan of the root session.
    const edit = isChild ? undefined : planEdit(events, told);
    if (edit) messages.push(edit);
    if (first || messages.length > 0) seen.markCurrent(sessionId, events);
    return messages;
  }
}

/** The plan revision when the agent of a session last wrote: what it knew before this process. Without a write, the current one. */
function revisionAtLastWrite(events: readonly BinderEvent[], sessionId: string): number {
  const last = events.findLastIndex((e) => e.session === sessionId && e.type !== "meta" && e.author.kind !== "human");
  return currentRevision(last < 0 ? events : events.slice(0, last + 1));
}

/**
 * The user's edits in `/binder` after revision `told`. The viewer runs in another process, and the event log is all it shares with this
 * one, so the edits are found there.
 */
function planEdit(events: readonly BinderEvent[], told: number): StepMessage | undefined {
  const { revisions, currentSteps } = deriveCached(events);
  const isUser = (r: (typeof revisions)[number]): boolean => r.event.author.kind === "human";
  const from = revisions.findIndex((r, i) => i >= told && isUser(r));
  if (from < 0) return undefined;
  const to = revisions.findLastIndex(isUser);
  // From the plan as the agent left it: its own revisions before the edit are no news to it.
  const before = revisions[from - 1];
  const after = revisions[to]!;
  const reset = [...new Set(revisions.slice(from, to + 1).flatMap((r) => r.reset))].filter((n) => after.steps.some((s) => s.n === n)).sort((a, b) => a - b);
  const text = planEditedText(before ? toDoc(before.markdown, before.steps) : "", toDoc(after.markdown, after.steps), currentSteps, reset);
  const replaced = to < revisions.length - 1 ? `\nThe plan was written again after this edit (revision ${revisions.length}): check with binder_read_plan that the user's change is still in it.` : "";
  return { text: text + replaced, description: "Plan edited by the user" };
}
