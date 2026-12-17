import { statSync } from "node:fs";
import { derive } from "./derive.ts";
import type { Derived, PlanStep, StepRun, StepState, UpdateAction } from "./derive.ts";
import { findSessionFile, resolveSession } from "./sessions.ts";
import { BinderError, binderDir, readEvents } from "./store.ts";
import type { Author, Binder, BinderEvent } from "./store.ts";

/**
 * Plan logic over events and the store, without Pi tools or hooks. Each operation returns the text a tool prints and
 * the structured data of its result; failures throw `BinderError` with a message meant for the agent.
 */

export const NO_PLAN = "no plan yet: call binder_set_plan first";

/** The one-time rejection (see "Plan changes made elsewhere"). */
export class PlanChangedError extends BinderError {
  constructor(revision: number) {
    super(`Not saved: the plan changed (revision ${revision}) after you last saw it. If your change still applies, call again and it will be saved.`);
    this.name = "PlanChangedError";
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The last plan revision each session has seen

/**
 * In memory, per session id. A session starts at the current revision (`markCurrent`), and moves on set_plan, copy_plan,
 * get_plan, status, the status and plan-edited messages, and the rejection (`markCurrent`).
 * A session that was never started is not checked.
 */
export class SeenRevisions {
  private readonly seen = new Map<string, number>();

  /** Sets the last seen revision of a session to the current one (0 when there is no plan). */
  markCurrent(sessionId: string, events: readonly BinderEvent[]): number {
    const revision = currentRevision(events);
    this.seen.set(sessionId, revision);
    return revision;
  }

  set(sessionId: string, revision: number): void {
    this.seen.set(sessionId, revision);
  }

  get(sessionId: string): number | undefined {
    return this.seen.get(sessionId);
  }
}

export function currentRevision(events: readonly BinderEvent[]): number {
  return events.reduce((n, e) => (e.type === "plan" ? n + 1 : n), 0);
}

export interface PlanContext {
  binder: Binder;
  /** The writing session. */
  sessionId: string;
  seen: SeenRevisions;
}

/** What every operation returns: the text for the agent and the data for `structuredContent`. */
export interface PlanResult<T> {
  text: string;
  data: T;
}

// ---------------------------------------------------------------------------------------------------------------------
// Text helpers

/** `1`, `1 and 2`, `1, 2 and 3`. */
export function joinNumbers(numbers: readonly number[]): string {
  if (numbers.length <= 1) return numbers.join("");
  return `${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;
}

/** `1–5`, `1–3, 5`, `2`. */
export function describeNumbers(numbers: readonly number[]): string {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j++;
    parts.push(j > i ? `${sorted[i]}–${sorted[j]}` : `${sorted[i]}`);
    i = j + 1;
  }
  return parts.join(", ");
}

export const statusLabel = (status: StepState): string => status.replace("_", " ");

const normalizeTitle = (title: string): string => title.replace(/\s+/g, " ").trim().toLowerCase();

// ---------------------------------------------------------------------------------------------------------------------
// Step references (shared by the step update and every write that names a step)

/**
 * The step of the current plan that a write names. Throws when there is no plan, the step is not in it, or the step was
 * started by a revision newer than the session last saw (once: the session then counts as having seen the plan).
 */
export function requireStep(ctx: PlanContext, n: number, d: Derived = derive(ctx.binder.events())): StepRun {
  const current = d.revisions.at(-1);
  if (!current) throw new BinderError(NO_PLAN);
  const run = d.currentSteps.find((s) => s.n === n);
  if (!run) {
    const numbers = d.currentSteps.map((s) => s.n);
    throw new BinderError(`step ${n} is not in the plan (${numbers.length === 0 ? "no steps" : `steps: ${describeNumbers(numbers)}`})`);
  }
  const seen = ctx.seen.get(ctx.sessionId);
  if (seen !== undefined && run.startedBy > seen) {
    ctx.seen.set(ctx.sessionId, current.revision);
    throw new PlanChangedError(current.revision);
  }
  return run;
}

// ---------------------------------------------------------------------------------------------------------------------
// binder_set_plan

export interface SetPlanInput {
  steps?: { n: number; title: string; description?: string | undefined }[] | undefined;
  markdown?: string | undefined;
  author?: Author | undefined;
}

export interface SetPlanData {
  reset: number[];
  cleared: number[];
}

function validateSteps(input: unknown): PlanStep[] {
  if (!Array.isArray(input)) throw new BinderError("steps must be a list of {n, title, description?}");
  const steps: PlanStep[] = [];
  const seen = new Set<number>();
  const duplicates = new Set<number>();
  for (const item of input as unknown[]) {
    const s = item as { n?: unknown; title?: unknown; description?: unknown } | null;
    if (!s || typeof s.n !== "number" || !Number.isSafeInteger(s.n) || s.n < 0) {
      throw new BinderError(`step number must be a whole number, 0 or more (got ${JSON.stringify(s?.n)})`);
    }
    if (typeof s.title !== "string" || s.title.trim() === "") throw new BinderError(`step ${s.n}: the title is empty`);
    if (/[\r\n]/.test(s.title.trim())) throw new BinderError(`step ${s.n}: the title must be one line (put more in description)`);
    if (s.description !== undefined && typeof s.description !== "string") throw new BinderError(`step ${s.n}: description must be text`);
    if (seen.has(s.n)) duplicates.add(s.n);
    seen.add(s.n);
    const step: PlanStep = { n: s.n, title: s.title.trim() };
    if (s.description !== undefined && s.description.trim() !== "") step.description = s.description;
    steps.push(step);
  }
  if (duplicates.size > 0) {
    throw new BinderError(`duplicate step numbers: ${[...duplicates].join(", ")}. Step numbers must be unique.`);
  }
  return steps;
}

const sameSteps = (a: readonly PlanStep[], b: readonly PlanStep[]): boolean =>
  a.length === b.length && a.every((s, i) => s.n === b[i]!.n && s.title === b[i]!.title && (s.description ?? "") === (b[i]!.description ?? ""));

export function setPlan(ctx: PlanContext, input: SetPlanInput): PlanResult<SetPlanData> {
  if (input.markdown !== undefined && typeof input.markdown !== "string") throw new BinderError("markdown must be text");
  const given = input.steps === undefined ? undefined : validateSteps(input.steps);
  const events = ctx.binder.events();
  const d = derive(events);
  const previous = d.revisions.at(-1);

  const seen = ctx.seen.get(ctx.sessionId);
  if (previous && seen !== undefined && seen < previous.revision) {
    ctx.seen.set(ctx.sessionId, previous.revision);
    throw new PlanChangedError(previous.revision);
  }

  const markdown = input.markdown === undefined ? (previous?.markdown ?? "") : input.markdown.trim() === "" ? "" : input.markdown;
  const steps = given ?? previous?.steps ?? [];
  if (markdown === "" && steps.length === 0) {
    throw new BinderError(
      previous ? "the plan can't be empty: send markdown or at least one step, or leave things out to keep them" : "the first call needs markdown or at least one step",
    );
  }

  if (previous && previous.markdown === markdown && sameSteps(previous.steps, steps)) {
    ctx.seen.set(ctx.sessionId, previous.revision);
    return { text: "Plan saved.", data: { reset: [], cleared: [] } };
  }

  const before = new Map((previous?.steps ?? []).map((s) => [s.n, s]));
  const reset = steps.filter((s) => before.has(s.n) && normalizeTitle(before.get(s.n)!.title) !== normalizeTitle(s.title)).map((s) => s.n);
  const cleared = steps.filter((s) => s.description === undefined && before.get(s.n)?.description !== undefined).map((s) => s.n);

  ctx.binder.append({ type: "plan", markdown, steps, reset, ...(input.author ? { author: input.author } : {}) });
  ctx.seen.set(ctx.sessionId, currentRevision(ctx.binder.events()));

  let text = "Plan saved.";
  if (reset.length > 0) {
    text += ` ${reset.length === 1 ? "Step" : "Steps"} ${joinNumbers(reset)} ${reset.length === 1 ? "was" : "were"} reset to pending because ${reset.length === 1 ? "its title" : "their titles"} changed. If a step kept its meaning, restore its status with binder_update_step.`;
  }
  if (cleared.length > 0) text += ` ${cleared.length === 1 ? "Description" : "Descriptions"} removed from ${cleared.length === 1 ? "step" : "steps"} ${joinNumbers(cleared)}.`;
  return { text, data: { reset, cleared } };
}

// ---------------------------------------------------------------------------------------------------------------------
// binder_update_step

const STEP_ACTION_NAMES = ["start", "resolve", "block", "cancel", "reopen"] as const;

export interface UpdateStepInput {
  step: number;
  action: string;
  note?: string | undefined;
  commit?: string | undefined;
  author?: Author | undefined;
}

export function updateStep(ctx: PlanContext, input: UpdateStepInput): PlanResult<{ id: string }> {
  if (!(STEP_ACTION_NAMES as readonly string[]).includes(input.action)) {
    throw new BinderError(`action for a step must be one of: ${STEP_ACTION_NAMES.join(", ")}`);
  }
  const note = input.note?.trim() ? input.note : undefined;
  if (note === undefined && (input.action === "block" || input.action === "cancel")) {
    throw new BinderError(`a note is needed to ${input.action} a step: say ${input.action === "block" ? "what it waits for" : "why"}`);
  }
  requireStep(ctx, input.step);
  const { event } = ctx.binder.append({
    type: "update",
    step: input.step,
    action: input.action as UpdateAction,
    ...(note !== undefined ? { note } : {}),
    ...(input.commit ? { commit: input.commit } : {}),
    ...(input.author ? { author: input.author } : {}),
  });
  return { text: "Saved.", data: { id: event.id } };
}

// ---------------------------------------------------------------------------------------------------------------------
// binder_get_plan

export interface PlanStepView {
  n: number;
  title: string;
  description?: string;
  status: StepState;
}

export interface GetPlanData {
  markdown: string;
  steps: PlanStepView[];
}

export function stepViews(d: Derived): PlanStepView[] {
  return d.currentSteps.map((run) => ({ n: run.n, title: run.title, ...(run.description !== undefined ? { description: run.description } : {}), status: run.status }));
}

export function getPlan(ctx: PlanContext): PlanResult<GetPlanData> {
  const events = ctx.binder.events();
  const d = derive(events);
  const current = d.revisions.at(-1);
  if (!current) throw new BinderError(NO_PLAN);
  ctx.seen.set(ctx.sessionId, current.revision);
  const steps = stepViews(d);
  const parts: string[] = [];
  if (current.markdown !== "") parts.push(current.markdown);
  if (steps.length > 0) {
    parts.push(
      steps
        .map((s) => `${s.n} ${s.title} · ${statusLabel(s.status)}${s.description ? `\n${s.description.replace(/^/gm, "   ")}` : ""}`)
        .join("\n"),
    );
  }
  return { text: parts.join("\n\n"), data: { markdown: current.markdown, steps } };
}

// ---------------------------------------------------------------------------------------------------------------------
// binder_copy_plan

export interface CopyPlanLookup {
  storageDir: string;
  /** Where Pi keeps its session files (see `sessionsDirOf`). */
  sessionsDir: string;
}

export interface CopyPlanData {
  steps: { n: number; title: string; status: StepState }[];
}

const COPY_ACTIONS: Record<Exclude<StepState, "pending">, UpdateAction> = {
  done: "resolve",
  in_progress: "start",
  blocked: "block",
  cancelled: "cancel",
};

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The root session id of the binder that a session id (full or prefix, any session of the binder) names. */
export function findSourceBinder(query: string, lookup: CopyPlanLookup): string {
  const q = query.trim();
  if (q === "") throw new BinderError("session_id is empty");
  if (!/[\\/]/.test(q) && q !== "." && q !== ".." && isDir(binderDir(lookup.storageDir, q))) return q;
  const found = findSessionFile(q, { sessionsDir: lookup.sessionsDir });
  if (!found.ok) {
    if (found.error === "ambiguous") throw new BinderError(`session id "${q}" matches several sessions (${found.matches.join(", ")}): use a longer prefix`);
    throw new BinderError(`unknown session "${q}": no binder and no session file with that id`);
  }
  const session = resolveSession(found.file, { sessionsDir: lookup.sessionsDir });
  if (session.kind === "none") throw new BinderError(`session ${found.id} has no readable session header, so its binder cannot be found`);
  return session.rootId;
}

export function copyPlan(ctx: PlanContext, input: { session_id: string; author?: Author | undefined }, lookup: CopyPlanLookup): PlanResult<CopyPlanData> {
  const query = input.session_id.trim();
  const rootId = findSourceBinder(input.session_id, lookup);
  if (rootId === ctx.binder.rootId) throw new BinderError("that is this session's own binder: copy a plan from another session");
  const sourceDir = binderDir(lookup.storageDir, rootId);
  const sourceEvents = readEvents(sourceDir);
  if (sourceEvents.length === 0) throw new BinderError(`session ${query} has no binder`);
  const source = derive(sourceEvents);
  const revision = source.revisions.at(-1);
  if (!revision) throw new BinderError(`binder ${rootId} has no plan to copy`);

  const current = derive(ctx.binder.events()).revisions.at(-1);
  const mine = new Set((current?.steps ?? []).map((s) => s.n));
  const reset = revision.steps.filter((s) => mine.has(s.n)).map((s) => s.n);

  const steps = source.currentSteps.map((run) => ({ n: run.n, title: run.title, status: run.status, note: run.statusUpdate?.event.note, commit: run.statusUpdate?.event.commit }));
  ctx.binder.appendMany([
    {
      type: "plan",
      markdown: revision.markdown,
      steps: revision.steps.map((s) => ({ ...s })),
      reset,
      copied_from: { root_session: rootId, id: revision.event.id },
      ...(input.author ? { author: input.author } : {}),
    },
    { type: "meta", key: "copied_from", value: rootId },
    ...steps
      .filter((s): s is typeof s & { status: Exclude<StepState, "pending"> } => s.status !== "pending")
      .map((s) => ({
        type: "update",
        step: s.n,
        action: COPY_ACTIONS[s.status],
        note: s.note ? `Copied from ${rootId}: ${s.note}` : `Copied from ${rootId}`,
        ...(s.commit ? { commit: s.commit } : {}),
        ...(input.author ? { author: input.author } : {}),
      })),
  ]);
  ctx.seen.markCurrent(ctx.sessionId, ctx.binder.events());

  const text = steps.length === 0 ? "Plan copied. It has no steps." : steps.map((s) => `${s.n} ${s.title} · ${statusLabel(s.status)}`).join("\n");
  return { text, data: { steps: steps.map(({ n, title, status }) => ({ n, title, status })) } };
}
