import { prNumber } from "./pr.ts";
import type { Author, BinderEvent } from "./store.ts";

/**
 * Derived state: computed from the events when read, never stored.
 * Order is FILE ORDER (the position in `events.jsonl`), not id or `ts`: the latest state-changing update in the file wins.
 */

export type UpdateAction = "start" | "resolve" | "block" | "cancel" | "reopen" | "reply";

export interface Update {
  event: BinderEvent;
  action: UpdateAction;
  note: string | undefined;
  commit: string | undefined;
  author: Author;
}

export type FindingState = "open" | "blocked" | "resolved" | "cancelled";
export type VerificationState = "pass" | "fail" | "blocked" | "cancelled";
export type RecordState = "active" | "cancelled" | "replaced";

export const RECORD_TYPES = ["requirement", "decision", "note", "report", "deviation", "pr"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

const isRecordType = (type: string): type is RecordType => (RECORD_TYPES as readonly string[]).includes(type);

/** Finding action → state. `reply` is not here: it changes nothing. */
const FINDING_ACTIONS: Partial<Record<UpdateAction, FindingState>> = {
  block: "blocked",
  resolve: "resolved",
  cancel: "cancelled",
  reopen: "open",
};

/** Step action → state. */
export type StepState = "pending" | "in_progress" | "done" | "blocked" | "cancelled";
export const STEP_ACTIONS: Partial<Record<UpdateAction, StepState>> = {
  start: "in_progress",
  resolve: "done",
  block: "blocked",
  cancel: "cancelled",
  reopen: "pending",
};

export interface PlanStep {
  n: number;
  title: string;
  description?: string;
}

export interface StepChange {
  kind: "added" | "removed" | "reset" | "description";
  n: number;
  title: string;
}

export interface PlanRevision {
  /** 1, 2, 3, ...: the position among the plan events. */
  revision: number;
  event: BinderEvent;
  markdown: string;
  steps: PlanStep[];
  /** Step numbers this revision reset. */
  reset: number[];
  copiedFrom: { root_session: string; id: string } | undefined;
  /** Against the revision before (the first revision adds all). */
  changes: StepChange[];
}

/**
 * One step as it lives from the revision that started it (new, or reset) until a revision resets or removes it.
 * Events about step N belong to the run that was current when they were written.
 */
export interface StepRun {
  n: number;
  /** The title in the last revision the run was part of. */
  title: string;
  description: string | undefined;
  startedBy: number;
  endedBy: number | undefined;
  endReason: "reset" | "removed" | undefined;
  status: StepState;
  /** The latest state-changing update: its note and commit. */
  statusUpdate: Update | undefined;
  /** Updates about this step, in file order. */
  updates: Update[];
  /** Findings (first version), verifications, deviations and updates that name this step, in file order. */
  history: BinderEvent[];
  /** The latest verification that is not cancelled. */
  verification: VerificationView | undefined;
}

export type PlanDeviation =
  | { kind: "revision"; at: number; revision: PlanRevision }
  | { kind: "cancelled"; at: number; step: StepRun; note: string | undefined }
  | { kind: "record"; at: number; record: RecordView };

export interface FindingView {
  kind: "finding";
  /** The id of the first version: the one `binder_add_findings` returns, also for later versions. */
  id: string;
  /** The first version. */
  event: BinderEvent;
  /** The newest version: what to show. */
  latest: BinderEvent;
  /** All versions in file order; ids of all of them lead here. */
  versions: BinderEvent[];
  /** More than one version: the body was edited at the source. */
  edited: boolean;
  state: FindingState;
  updates: Update[];
}

export interface VerificationView {
  kind: "verification";
  id: string;
  event: BinderEvent;
  state: VerificationState;
  updates: Update[];
}

export interface RecordView {
  kind: "record";
  id: string;
  event: BinderEvent;
  type: RecordType;
  state: RecordState;
  /** The newer record that replaces this one. */
  replacedBy: string | undefined;
  updates: Update[];
}

export type ItemView = FindingView | VerificationView | RecordView;

export interface Derived {
  findings: FindingView[];
  verifications: VerificationView[];
  records: RecordView[];
  /** Findings by `source` + `external_id` (see `findingKey`). */
  findingsByKey: Map<string, FindingView>;
  /** Any item by any of its event ids (all versions of a finding map to the same view). */
  byId: Map<string, ItemView>;
  /** Every meta event per key, in file order. The latest one wins for single-valued keys (`pr`, `title`, `branch`). */
  meta: Map<string, BinderEvent[]>;

  /** The same revisions with their steps and step changes. */
  revisions: PlanRevision[];
  /** Updates about a step (`step` instead of `about`), in file order. Step state comes from `STEP_ACTIONS`. */
  stepUpdates: Update[];
  /** Every step ever started, in the order a revision started it (see `StepRun`). */
  steps: StepRun[];
  /** The steps of the current revision, in plan order. Empty without a plan. */
  currentSteps: StepRun[];
  /** Steps that a revision reset or removed, with their history. */
  earlierSteps: StepRun[];
  /** The deviations list: plan changes during implementation, cancelled steps, deviation records. In file order. */
  deviations: PlanDeviation[];
  /** Updates whose `about` is not an item in this binder (kept so nothing is lost). */
  orphanUpdates: Update[];
}

const str = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** The key that makes two finding events one finding: `source` + `external_id`. */
export function findingKey(event: Readonly<Record<string, unknown>>): string | undefined {
  const source = str(event.source);
  const externalId = str(event.external_id);
  return source !== undefined && externalId !== undefined ? JSON.stringify([source, externalId]) : undefined;
}

function toUpdate(event: BinderEvent): Update {
  return {
    event,
    action: event.action as UpdateAction,
    note: str(event.note),
    commit: str(event.commit),
    author: event.author,
  };
}

export function derive(events: readonly BinderEvent[]): Derived {
  const d: Derived = {
    findings: [],
    findingsByKey: new Map(),
    verifications: [],
    records: [],
    byId: new Map(),
    meta: new Map(),
    revisions: [],
    stepUpdates: [],
    steps: [],
    currentSteps: [],
    earlierSteps: [],
    deviations: [],
    orphanUpdates: [],
  };
  const findingByKey = d.findingsByKey;

  // Pass 1: the items themselves.
  for (const event of events) {
    switch (event.type) {
      case "finding": {
        const key = findingKey(event);
        const known = key === undefined ? undefined : findingByKey.get(key);
        if (known) {
          known.versions.push(event);
          known.latest = event;
          known.edited = true;
          d.byId.set(event.id, known);
          break;
        }
        const view: FindingView = { kind: "finding", id: event.id, event, latest: event, versions: [event], edited: false, state: "open", updates: [] };
        if (key !== undefined) findingByKey.set(key, view);
        d.findings.push(view);
        d.byId.set(event.id, view);
        break;
      }
      case "verification": {
        const result = event.result === "pass" || event.result === "fail" || event.result === "blocked" ? event.result : "fail";
        const view: VerificationView = { kind: "verification", id: event.id, event, state: result, updates: [] };
        d.verifications.push(view);
        d.byId.set(event.id, view);
        break;
      }
      case "plan":
        break;
      case "meta": {
        const key = str(event.key);
        if (key !== undefined) {
          const list = d.meta.get(key) ?? [];
          list.push(event);
          d.meta.set(key, list);
        }
        break;
      }
      default:
        if (isRecordType(event.type)) {
          const view: RecordView = { kind: "record", id: event.id, event, type: event.type, state: "active", replacedBy: undefined, updates: [] };
          d.records.push(view);
          d.byId.set(event.id, view);
        }
    }
  }

  // Pass 2: state changes, in file order, so the latest one wins even when its id is smaller.
  for (const event of events) {
    if (event.type === "update") {
      const update = toUpdate(event);
      const about = str(event.about);
      if (about === undefined) {
        if (event.step !== undefined) d.stepUpdates.push(update);
        else d.orphanUpdates.push(update);
        continue;
      }
      const item = d.byId.get(about);
      if (!item) {
        d.orphanUpdates.push(update);
        continue;
      }
      item.updates.push(update);
      if (item.kind === "finding") {
        const state = FINDING_ACTIONS[update.action];
        if (state) item.state = state;
      } else if (update.action === "cancel") {
        // Verifications and records have only `cancel`.
        item.state = "cancelled";
      }
    } else if (isRecordType(event.type)) {
      const target = str(event.replaces);
      const replaced = target === undefined ? undefined : d.byId.get(target);
      if (replaced?.kind === "record" && replaced.id !== event.id) {
        replaced.state = "replaced";
        replaced.replacedBy = event.id;
      }
    }
  }
  deriveSteps(events, d);
  return d;
}

const isStepNumber = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);

function storedSteps(value: unknown): PlanStep[] {
  if (!Array.isArray(value)) return [];
  const steps: PlanStep[] = [];
  for (const item of value as unknown[]) {
    const s = item as Record<string, unknown> | null;
    if (!s || !isStepNumber(s.n) || typeof s.title !== "string") continue;
    const step: PlanStep = { n: s.n, title: s.title };
    const description = str(s.description);
    if (description !== undefined) step.description = description;
    steps.push(step);
  }
  return steps;
}

/** Steps across revisions, in one pass over the events in file order (see the plan's "Steps across revisions"). */
function deriveSteps(events: readonly BinderEvent[], d: Derived): void {
  const updateOf = new Map<BinderEvent, Update>(d.stepUpdates.map((u) => [u.event, u]));
  const position = new Map<BinderEvent, number>(events.map((e, i) => [e, i]));
  let live = new Map<number, StepRun>();
  let leftPending = false;

  for (const event of events) {
    if (event.type === "plan") {
      const revision = d.revisions.length + 1;
      const steps = storedSteps(event.steps);
      const reset = Array.isArray(event.reset) ? (event.reset as unknown[]).filter(isStepNumber) : [];
      const copied = event.copied_from as { root_session?: unknown; id?: unknown } | undefined;
      const rev: PlanRevision = {
        revision,
        event,
        markdown: typeof event.markdown === "string" ? event.markdown : "",
        steps,
        reset,
        copiedFrom: copied && typeof copied.root_session === "string" && typeof copied.id === "string" ? { root_session: copied.root_session, id: copied.id } : undefined,
        changes: [],
      };
      const next = new Map<number, StepRun>();
      for (const step of steps) {
        const before = live.get(step.n);
        if (before && !reset.includes(step.n)) {
          if ((before.description ?? "") !== (step.description ?? "")) rev.changes.push({ kind: "description", n: step.n, title: step.title });
          before.title = step.title;
          before.description = step.description;
          next.set(step.n, before);
          continue;
        }
        if (before) {
          before.endedBy = revision;
          before.endReason = "reset";
        }
        rev.changes.push({ kind: before ? "reset" : "added", n: step.n, title: step.title });
        const run: StepRun = {
          n: step.n,
          title: step.title,
          description: step.description,
          startedBy: revision,
          endedBy: undefined,
          endReason: undefined,
          status: "pending",
          statusUpdate: undefined,
          updates: [],
          history: [],
          verification: undefined,
        };
        d.steps.push(run);
        next.set(step.n, run);
      }
      for (const [n, run] of live) {
        if (next.has(n)) continue;
        run.endedBy = revision;
        run.endReason = "removed";
        rev.changes.push({ kind: "removed", n, title: run.title });
      }
      if (leftPending) d.deviations.push({ kind: "revision", at: position.get(event)!, revision: rev });
      live = next;
      d.revisions.push(rev);
      continue;
    }

    if (!isStepNumber(event.step)) continue;
    if (event.type !== "finding" && event.type !== "verification" && event.type !== "update" && event.type !== "deviation") continue;
    if (event.type === "update" && str(event.about) !== undefined) continue;
    // A later version of a finding is the same finding: only the first one is history.
    const item = d.byId.get(event.id);
    if (item?.kind === "finding" && item.id !== event.id) continue;
    const run = live.get(event.step);
    if (!run) continue;
    run.history.push(event);
    const update = updateOf.get(event);
    if (!update) continue;
    run.updates.push(update);
    const state = STEP_ACTIONS[update.action];
    if (state) {
      run.status = state;
      run.statusUpdate = update;
      if (state !== "pending") leftPending = true;
    }
  }

  const last = d.revisions.at(-1);
  d.currentSteps = last ? last.steps.map((s) => live.get(s.n)!) : [];
  d.earlierSteps = d.steps.filter((run) => run.endedBy !== undefined);

  for (const run of d.steps) {
    for (const event of [...run.history].reverse()) {
      const view = event.type === "verification" ? d.byId.get(event.id) : undefined;
      if (view?.kind === "verification" && view.state !== "cancelled") {
        run.verification = view;
        break;
      }
    }
    if (run.status === "cancelled" && run.statusUpdate) {
      d.deviations.push({ kind: "cancelled", at: position.get(run.statusUpdate.event)!, step: run, note: run.statusUpdate.note });
    }
  }
  for (const record of d.records) {
    if (record.type === "deviation" && record.state === "active") d.deviations.push({ kind: "record", at: position.get(record.event)!, record });
  }
  d.deviations.sort((a, b) => a.at - b.at);
}

const derived = new WeakMap<readonly BinderEvent[], Derived>();

/**
 * `derive`, remembered per events array. For arrays that never change: `readEvents` (and so `binder.events()`) returns
 * the same array until the file changes. The result is shared: callers must not change it.
 */
export function deriveCached(events: readonly BinderEvent[]): Derived {
  let d = derived.get(events);
  if (!d) {
    d = derive(events);
    if (events.length > 0) derived.set(events, d);
  }
  return d;
}

/** The latest meta event of a key (file order), e.g. `pr`, `title`, `branch`. */
export function latestMeta(d: Derived, key: string): BinderEvent | undefined {
  return d.meta.get(key)?.at(-1);
}

/** The binder's PR: the latest active `pr` record, else the latest `pr` meta event (written by older versions). */
export function currentPr(d: Derived): { url: string; number: number | undefined } | undefined {
  const record = d.records.findLast((r) => r.type === "pr" && r.state === "active");
  const url = str(record ? record.event.url : latestMeta(d, "pr")?.value);
  return url ? { url, number: prNumber(url) } : undefined;
}

/**
 * The finding that `source` + `external_id` already name, for `binder_add_findings`.
 * `outcome` says what adding `candidate` would do: `same` returns the existing id, `edited` stores a new version.
 * The body is compared with the newest version, so adding the same edited text twice stores one version.
 */
export function lookupFinding(
  d: Derived,
  candidate: { source?: string | undefined; external_id?: string | undefined; body?: string | undefined },
): { finding: FindingView; outcome: "same" | "edited" } | undefined {
  const key = findingKey(candidate);
  const finding = key === undefined ? undefined : d.findingsByKey.get(key);
  if (!finding) return undefined;
  const sameBody = (str(finding.latest.body) ?? "") === (candidate.body ?? "");
  return { finding, outcome: sameBody ? "same" : "edited" };
}
