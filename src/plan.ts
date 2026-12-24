import { readdirSync, statSync } from "node:fs";
import { deriveCached } from "./derive.ts";
import type { Derived, PlanStep, StepRun, StepState, UpdateAction } from "./derive.ts";
import { fromDoc, layoutDoc, normalizeTitle, renumberedText } from "./plan-doc.ts";
import type { DocLayout, ParsedDoc, Renumbered } from "./plan-doc.ts";
import { findSessionFile, resolveSession } from "./sessions.ts";
import { BinderError, TRASH_DIR, binderDir, readEvents } from "./store.ts";
import type { Author, Binder, BinderEvent } from "./store.ts";

/**
 * Plan logic over events and the store, without Pi tools or hooks. Each operation returns the text a tool prints and
 * the structured data of its result; failures throw `BinderError` with a message meant for the agent.
 */

export const NO_PLAN = "no plan yet: call binder_write_plan first";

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
 * In memory, per session id. A session starts at the current revision (`markCurrent`), and moves on write_plan (also a copy), edit_plan,
 * read_plan, status, the status and plan-edited messages, and the rejection (`markCurrent`).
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

  /** Every session is unchecked again (the binder was removed). */
  clear(): void {
    this.seen.clear();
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

// ---------------------------------------------------------------------------------------------------------------------
// Step references (shared by the step update and every write that names a step)

/**
 * The step of the current plan that a write names. Throws when there is no plan, the step is not in it, or the step was
 * started by a revision newer than the session last saw (once: the session then counts as having seen the plan).
 */
export function requireStep(ctx: PlanContext, n: number, d: Derived = deriveCached(ctx.binder.events())): StepRun {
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
// binder_write_plan

export interface SetPlanInput {
  steps?: { n: number; title: string; description?: string | undefined }[] | undefined;
  markdown?: string | undefined;
  author?: Author | undefined;
  /** The source of a copy (`binder_write_plan` with `copy_from_session_id`): the revision is written even when nothing changed, so the link is kept. */
  copiedFrom?: { root_session: string; id: string } | undefined;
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
  const d = deriveCached(events);
  const previous = d.revisions.at(-1);

  const seen = ctx.seen.get(ctx.sessionId);
  if (previous && seen !== undefined && seen < previous.revision) {
    ctx.seen.set(ctx.sessionId, previous.revision);
    throw new PlanChangedError(previous.revision);
  }

  const markdown = input.markdown === undefined ? (previous?.markdown ?? "") : input.markdown.trim() === "" ? "" : input.markdown;
  const steps = given ?? previous?.steps ?? [];
  if (markdown === "" && steps.length === 0) {
    throw new BinderError(previous ? "the plan can't be empty: keep plan text or at least one step" : "the first plan needs plan text or at least one step");
  }

  if (previous && !input.copiedFrom && previous.markdown === markdown && sameSteps(previous.steps, steps)) {
    ctx.seen.set(ctx.sessionId, previous.revision);
    return { text: "Plan saved.", data: { reset: [], cleared: [] } };
  }

  const before = new Map((previous?.steps ?? []).map((s) => [s.n, s]));
  const reset = steps.filter((s) => before.has(s.n) && normalizeTitle(before.get(s.n)!.title) !== normalizeTitle(s.title)).map((s) => s.n);
  const cleared = steps.filter((s) => s.description === undefined && before.get(s.n)?.description !== undefined).map((s) => s.n);

  ctx.binder.append({
    type: "plan",
    markdown,
    steps,
    reset,
    ...(input.copiedFrom ? { copied_from: input.copiedFrom } : {}),
    ...(input.author ? { author: input.author } : {}),
  });
  ctx.seen.set(ctx.sessionId, currentRevision(ctx.binder.events()));

  let text = "Plan saved.";
  if (reset.length > 0) {
    text += ` ${reset.length === 1 ? "Step" : "Steps"} ${joinNumbers(reset)} ${reset.length === 1 ? "was" : "were"} reset to pending because ${reset.length === 1 ? "its title" : "their titles"} changed. If a step kept its meaning, restore its status with binder_update_step.`;
  }
  if (cleared.length > 0) text += ` ${cleared.length === 1 ? "Description" : "Descriptions"} removed from ${cleared.length === 1 ? "step" : "steps"} ${joinNumbers(cleared)}.`;
  return { text, data: { reset, cleared } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Plan documents (binder_write_plan, binder_edit_plan, and the user's edit in /binder)

/** The text that is stored for edited plan text: line ends and trailing white space cleaned, with the final newline the previous revision had (else the diff shows the last line as changed). */
export function storedPlanText(text: string, previous: string): string {
  const body = text.replace(/\r\n/g, "\n").trimEnd();
  return body !== "" && previous.endsWith("\n") ? `${body}\n` : body;
}

export interface DocPlanData extends SetPlanData {
  /** Steps whose number another step of the document already had, with the free number they got. */
  renumbered: Renumbered[];
}

/**
 * Stores a plan that `fromDoc` read from a document, through `setPlan` (so the stale-plan check of `ctx.seen` applies).
 * The text names the steps that got a new number.
 */
export function storeParsedPlan(ctx: PlanContext, plan: Exclude<ParsedDoc, { error: string }>, author: Author | undefined): PlanResult<DocPlanData> {
  const previous = deriveCached(ctx.binder.events()).revisions.at(-1);
  const markdown = previous && plan.markdown !== previous.markdown ? storedPlanText(plan.markdown, previous.markdown) : plan.markdown;
  const saved = setPlan(ctx, { markdown, steps: plan.steps, author });
  return { text: [saved.text, ...renumberedText(plan.renumbered)].join(" "), data: { ...saved.data, renumbered: plan.renumbered } };
}

/** Reads a plan document written by the agent; parse errors name the line. */
function parseAgentDoc(text: string, current: { markdown: string; steps: readonly PlanStep[] }): Exclude<ParsedDoc, { error: string }> {
  const parsed = fromDoc(text, current);
  if ("error" in parsed) throw new BinderError(`Not saved: ${parsed.error}`);
  return parsed;
}

const EMPTY_PLAN = { markdown: "", steps: [] as PlanStep[] };

/** `binder_write_plan`: the full plan document. */
export function writePlan(ctx: PlanContext, input: { markdown: string }): PlanResult<DocPlanData> {
  if (typeof input.markdown !== "string") throw new BinderError("markdown must be text: the full plan document");
  const current = deriveCached(ctx.binder.events()).revisions.at(-1) ?? EMPTY_PLAN;
  return storeParsedPlan(ctx, parseAgentDoc(input.markdown, current), undefined);
}

export interface PlanEdit {
  old_text: string;
  new_text: string;
}

/** Applies exact replacements to a text, with the rules of Pi's `edit` tool: each old text is found exactly once, edits don't overlap, all match the original. Throws when one fails, so nothing changes. */
export function applyEdits(text: string, edits: readonly PlanEdit[]): string {
  if (!Array.isArray(edits) || edits.length === 0) throw new BinderError("edits is empty: give at least one {old_text, new_text}");
  const label = (i: number) => (edits.length === 1 ? "old_text" : `edits[${i}].old_text`);
  const found = edits.map((edit, i) => {
    if (typeof edit?.old_text !== "string" || typeof edit.new_text !== "string") throw new BinderError(`edits[${i}] needs old_text and new_text`);
    if (edit.old_text === "") throw new BinderError(`${label(i)} is empty`);
    const at = text.indexOf(edit.old_text);
    if (at === -1) throw new BinderError(`Not saved: ${label(i)} is not in the plan document. Copy it exactly from binder_read_plan.`);
    if (text.indexOf(edit.old_text, at + 1) !== -1) throw new BinderError(`Not saved: ${label(i)} is in the plan document more than once. Add lines around it to make it unique.`);
    return { i, at, end: at + edit.old_text.length, new_text: edit.new_text };
  });
  found.sort((a, b) => a.at - b.at);
  for (let k = 1; k < found.length; k++) {
    if (found[k]!.at < found[k - 1]!.end) throw new BinderError(`Not saved: edits[${found[k - 1]!.i}] and edits[${found[k]!.i}] overlap. Merge them into one edit.`);
  }
  let out = "";
  let pos = 0;
  for (const f of found) {
    out += text.slice(pos, f.at) + f.new_text;
    pos = f.end;
  }
  return out + text.slice(pos);
}

export interface EditPlanData extends DocPlanData {
  revision: number;
  /** The steps the edit added or changed, with their line ranges in the new document. */
  steps: { n: number; title: string; start: number; end: number }[];
}

const sameStep = (a: PlanStep | undefined, b: PlanStep): boolean => a !== undefined && a.title === b.title && (a.description ?? "") === (b.description ?? "");

/** `binder_edit_plan`: exact replacements in the current plan document. */
export function editPlan(ctx: PlanContext, input: { edits: PlanEdit[] }): PlanResult<EditPlanData> {
  const previous = deriveCached(ctx.binder.events()).revisions.at(-1);
  if (!previous) throw new BinderError(NO_PLAN);
  const before = layoutDoc(previous.markdown, previous.steps);
  const saved = storeParsedPlan(ctx, parseAgentDoc(applyEdits(before.text, input.edits), previous), undefined);

  const current = deriveCached(ctx.binder.events()).revisions.at(-1)!;
  const after = layoutDoc(current.markdown, current.steps);
  const old = new Map(previous.steps.map((s) => [s.n, s]));
  const oldRange = new Map(before.steps.map((r) => [r.n, r]));
  const touched = current.steps.filter((s) => !sameStep(old.get(s.n), s));
  const ranges = new Map(after.steps.map((r) => [r.n, r]));
  const lines = touched.map((s) => `  ${s.n} ${s.title} · lines ${rangeText(ranges.get(s.n)!)}`);
  if (current.markdown !== previous.markdown && after.markdown) lines.unshift(`  Plan text · lines ${rangeText(after.markdown)}`);
  const moved = after.steps.some((r) => !touched.some((s) => s.n === r.n) && oldRange.has(r.n) && oldRange.get(r.n)!.start !== r.start);
  if (moved) lines.push("Other steps moved: binder_status lists their new line ranges.");
  return {
    text: [saved.text, ...lines].join("\n"),
    data: { ...saved.data, revision: current.revision, steps: touched.map((s) => ({ n: s.n, title: s.title, start: ranges.get(s.n)!.start, end: ranges.get(s.n)!.end })) },
  };
}

/** `83–110`, or `83` for one line. */
export const rangeText = (r: { start: number; end: number }): string => (r.start === r.end ? `${r.start}` : `${r.start}–${r.end}`);

// ---------------------------------------------------------------------------------------------------------------------
// binder_update_step

const STEP_ACTION_NAMES = ["start", "resolve", "block", "cancel", "reopen"] as const;

export interface UpdateStepInput {
  step: number;
  action: string;
  note?: string | undefined;
  commit?: string | undefined;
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
  });
  return { text: "Saved.", data: { id: event.id } };
}

// ---------------------------------------------------------------------------------------------------------------------
// binder_read_plan

/** A step of the current plan with its status and the line range of its block in the plan document. */
export interface PlanStepView {
  n: number;
  title: string;
  status: StepState;
  start: number;
  end: number;
}

/** The current plan document and its steps. Undefined without a plan. */
export function currentDoc(d: Derived): { revision: number; layout: DocLayout; steps: PlanStepView[] } | undefined {
  const current = d.revisions.at(-1);
  if (!current) return undefined;
  const layout = layoutDoc(current.markdown, current.steps);
  const ranges = new Map(layout.steps.map((r) => [r.n, r]));
  const steps = d.currentSteps.map((run) => ({ n: run.n, title: run.title, status: run.status, start: ranges.get(run.n)!.start, end: ranges.get(run.n)!.end }));
  return { revision: current.revision, layout, steps };
}

/** A page of `binder_read_plan` is cut at this many lines or bytes, like Pi's `read`. */
export const PAGE_LINES = 2000;
export const PAGE_BYTES = 50 * 1024;

export interface ReadPlanData {
  /** The lines of this page. */
  document: string;
  revision: number;
  /** The lines of this page; `end` is below `start` when the page is past the end. */
  range: { start: number; end: number };
  total_lines: number;
  steps: PlanStepView[];
}

export function readPlan(ctx: PlanContext, input: { offset?: number | undefined; limit?: number | undefined } = {}): PlanResult<ReadPlanData> {
  for (const key of ["offset", "limit"] as const) {
    const v = input[key];
    if (v !== undefined && (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1)) throw new BinderError(`${key} must be a whole number, 1 or more`);
  }
  const doc = currentDoc(deriveCached(ctx.binder.events()));
  if (!doc) throw new BinderError(NO_PLAN);
  const seen = ctx.seen.get(ctx.sessionId);
  ctx.seen.set(ctx.sessionId, doc.revision);

  const total = doc.layout.lines;
  const all = doc.layout.text.split("\n").slice(0, total);
  const start = input.offset ?? 1;
  const page: string[] = [];
  let bytes = 0;
  for (let i = start - 1; i < total && page.length < (input.limit ?? PAGE_LINES); i++) {
    bytes += Buffer.byteLength(all[i]!, "utf8") + 1;
    if (page.length > 0 && bytes > PAGE_BYTES) break;
    page.push(all[i]!);
  }
  const end = start + page.length - 1;

  const lines: string[] = [];
  if (input.offset !== undefined && seen !== undefined && seen < doc.revision) {
    lines.push(`The plan changed since you last saw it (now revision ${doc.revision}): line ranges may have moved. Read binder_status again for the new ones.`);
  }
  if (page.length === 0) lines.push(`revision ${doc.revision} · line ${start} is past the end: the document has ${total} lines`);
  else {
    lines.push(`revision ${doc.revision} · lines ${start}–${end} of ${total}`, ...page);
    if (end < total) lines.push(`… ${total - end} more lines: binder_read_plan {offset: ${end + 1}}`);
  }
  return {
    text: lines.join("\n"),
    data: { document: page.join("\n"), revision: doc.revision, range: { start, end }, total_lines: total, steps: doc.steps },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// binder_write_plan with copy_from_session_id

export interface CopyPlanLookup {
  storageDir: string;
  /** Where Pi keeps its session files (see `sessionsDirOf`). */
  sessionsDir: string;
}

export interface CopyPlanData {
  steps: { n: number; title: string; status: StepState }[];
}

/** The update that gives a step a status. */
const STATUS_ACTIONS: Record<StepState, UpdateAction> = {
  pending: "reopen",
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

const binderIds = (storageDir: string): string[] => {
  try {
    return readdirSync(storageDir).filter((name) => name !== TRASH_DIR && isDir(binderDir(storageDir, name)));
  } catch {
    return [];
  }
};

/** The root session id of the binder that a session id (full or prefix, any session of the binder) names. */
export function findSourceBinder(query: string, lookup: CopyPlanLookup): string {
  const q = query.trim();
  if (q === "") throw new BinderError("session_id is empty");
  if (!/[\\/]/.test(q) && q !== "." && q !== ".." && isDir(binderDir(lookup.storageDir, q))) return q;
  const found = findSessionFile(q, { sessionsDir: lookup.sessionsDir });
  if (!found.ok) {
    // An OpenCode session has no file: the start of its id is found among the binder folders.
    const ids = found.error === "ambiguous" ? found.matches : binderIds(lookup.storageDir).filter((id) => id.startsWith(q));
    if (ids.length > 1) throw new BinderError(`session id "${q}" matches several sessions (${ids.join(", ")}): use a longer prefix`);
    if (ids.length === 1) return ids[0]!;
    throw new BinderError(`unknown session "${q}": no binder and no session file with that id`);
  }
  const session = resolveSession(found.file, { sessionsDir: lookup.sessionsDir });
  if (session.kind === "none") throw new BinderError(`session ${found.id} has no readable session header, so its binder cannot be found`);
  return session.rootId;
}

export function copyPlan(ctx: PlanContext, input: { session_id: string }, lookup: CopyPlanLookup): PlanResult<CopyPlanData> {
  const query = input.session_id.trim();
  const rootId = findSourceBinder(input.session_id, lookup);
  if (rootId === ctx.binder.rootId) throw new BinderError("that is this session's own binder: copy a plan from another session");
  const sourceDir = binderDir(lookup.storageDir, rootId);
  const sourceEvents = readEvents(sourceDir);
  if (sourceEvents.length === 0) throw new BinderError(`session ${query} has no binder`);
  const source = deriveCached(sourceEvents);
  const revision = source.revisions.at(-1);
  if (!revision) throw new BinderError(`binder ${rootId} has no plan to copy`);

  // Written like any plan write: a step that keeps its number and title continues, one whose title changed is reset.
  setPlan(ctx, { markdown: revision.markdown, steps: revision.steps.map((s) => ({ ...s })), copiedFrom: { root_session: rootId, id: revision.event.id } });

  // Then every step whose status here differs from the source gets the source status.
  const here = new Map(deriveCached(ctx.binder.events()).currentSteps.map((run) => [run.n, run.status]));
  const steps = source.currentSteps.map((run) => ({ n: run.n, title: run.title, status: run.status, note: run.statusUpdate?.event.note, commit: run.statusUpdate?.event.commit }));
  const updates = steps
    .filter((s) => here.get(s.n) !== s.status)
    .map((s) => ({
      type: "update",
      step: s.n,
      action: STATUS_ACTIONS[s.status],
      note: s.note ? `Copied from ${rootId}: ${s.note}` : `Copied from ${rootId}`,
      ...(s.commit ? { commit: s.commit } : {}),
    }));
  if (updates.length > 0) ctx.binder.appendMany(updates);

  const text = steps.length === 0 ? "Plan copied. It has no steps." : steps.map((s) => `${s.n} ${s.title} · ${statusLabel(s.status)}`).join("\n");
  return { text, data: { steps: steps.map(({ n, title, status }) => ({ n, title, status })) } };
}
