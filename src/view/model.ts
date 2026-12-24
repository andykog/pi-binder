import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { currentPr, derive, deriveCached, latestMeta } from "../derive.ts";
import { buildSessionIndex } from "../session-read.ts";
import type { SessionIndex } from "../session-read.ts";
import type { Derived, FindingView, StepRun, StepState } from "../derive.ts";
import { TRASH_DIR, binderDir, parseEvents, readEvents, readManifest } from "../store.ts";
import type { BinderEvent, Manifest } from "../store.ts";
import { planTitle } from "../tools/format.ts";
import { failedVerifications } from "../tools/read.ts";

/** The facts of a binder that the list shows and searches. */
export interface BinderFacts {
  branch: string | undefined;
  prNumber: number | undefined;
  prUrl: string | undefined;
  title: string | undefined;
  /** `open` and `blocked` findings: the ones that need action. */
  openFindings: number;
  hasPlan: boolean;
  stepsDone: number;
  stepsTotal: number;
  /** Where the steps stand as one state, undefined without steps (see `stepsState`). */
  stepsState: StepState | undefined;
  /** Failed checks not passed since (the rule of `binder_status`). */
  failedChecks: number;
  /** Records that are not cancelled or replaced. */
  records: number;
}

/** One state for all steps: any blocked, else all done or cancelled, else any started, else pending. */
function stepsState(steps: readonly StepRun[]): StepState | undefined {
  if (steps.length === 0) return undefined;
  if (steps.some((s) => s.status === "blocked")) return "blocked";
  if (steps.every((s) => s.status === "done" || s.status === "cancelled")) return "done";
  if (steps.some((s) => s.status !== "pending")) return "in_progress";
  return "pending";
}

/** The findings that need action: `open` and `blocked`. */
export const needsAction = (f: FindingView): boolean => f.state === "open" || f.state === "blocked";

export function factsOf(d: Derived): BinderFacts {
  const text = (key: string): string | undefined => {
    const value = latestMeta(d, key)?.value;
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  const pr = currentPr(d);
  const plan = d.revisions.at(-1);
  return {
    branch: text("branch"),
    prNumber: pr?.number,
    prUrl: pr?.url,
    title: plan && plan.markdown.trim() !== "" ? planTitle(plan.markdown) : undefined,
    openFindings: d.findings.filter(needsAction).length,
    hasPlan: plan !== undefined,
    stepsDone: d.currentSteps.filter((s) => s.status === "done").length,
    stepsTotal: d.currentSteps.length,
    stepsState: stepsState(d.currentSteps),
    failedChecks: failedVerifications(d).length,
    records: d.records.filter((r) => r.state === "active").length,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The list

/** The links a binder points to: the binder it was forked from, the ones whose plan it copied. */
export interface OutLinks {
  forkedFrom: string | undefined;
  copiedFrom: string[];
}

export interface BinderSummary extends BinderFacts {
  rootId: string;
  links: OutLinks;
  dir: string;
  manifest: Manifest | undefined;
  /** ISO time the binder started. */
  startedAt: string;
  repo: string;
  /** Lowercase text the search looks in (ids are not in it: UUIDs would match most digits and letters). */
  haystack: string;
  /** Lowercase root and session ids: a search word matches one only as its start. */
  ids: string[];
}

const summaries = new Map<string, { stamp: string; summary: BinderSummary }>();

/**
 * The events of a binder, parsed again and not remembered: a summary is all the list keeps, and `readEvents` would
 * hold the events of every binder in the folder until Pi exits.
 */
function readEventsOnce(dir: string): BinderEvent[] {
  let text: string;
  try {
    text = readFileSync(join(dir, "events.jsonl"), "utf8");
  } catch {
    return [];
  }
  return parseEvents(text);
}

function summarize(rootId: string, dir: string, events: readonly BinderEvent[], manifest: Manifest | undefined): BinderSummary {
  const d = derive(events);
  const facts = factsOf(d);
  const links: OutLinks = { forkedFrom: manifest?.forked_from ?? undefined, copiedFrom: [...new Set(d.revisions.flatMap((r) => (r.copiedFrom ? [r.copiedFrom.root_session] : [])))] };
  const sessions = new Set(events.map((e) => e.session));
  const repo = manifest?.repo_name ?? "";
  const haystack = [
    repo,
    manifest?.repo_remote ?? "",
    facts.branch ?? "",
    facts.prNumber !== undefined ? `PR #${facts.prNumber} #${facts.prNumber}` : "",
    facts.prUrl ?? "",
    facts.title ?? "",
  ]
    .join(" ")
    .toLowerCase();
  const ids = [rootId, ...sessions].map((id) => id.toLowerCase());
  return { ...facts, rootId, links, dir, manifest, startedAt: manifest?.started_at ?? events[0]?.ts ?? "", repo, haystack, ids };
}

/**
 * Every binder in the storage folder: the current one first, then the others newest first.
 * Built from manifests and meta events; a binder is read again only when its `events.jsonl` changed.
 */
export function listBinders(storageDir: string, currentRootId?: string): BinderSummary[] {
  let names: string[];
  try {
    names = readdirSync(storageDir);
  } catch {
    return [];
  }
  const list: BinderSummary[] = [];
  for (const name of names) {
    if (name === TRASH_DIR) continue;
    const dir = join(storageDir, name);
    const stamp = stampOf(dir) || (existsSync(join(dir, "manifest.json")) ? "manifest" : "");
    if (stamp === "") continue;
    const hit = summaries.get(dir);
    if (hit && hit.stamp === stamp) {
      list.push(hit.summary);
      continue;
    }
    const summary = summarize(name, dir, readEventsOnce(dir), readManifest(dir));
    summaries.set(dir, { stamp, summary });
    list.push(summary);
  }
  return list.sort((a, b) => Number(b.rootId === currentRootId) - Number(a.rootId === currentRootId) || b.startedAt.localeCompare(a.startedAt));
}

export interface IncomingLink {
  kind: "forked" | "copied";
  /** The binder that has the link. */
  rootId: string;
  branch: string | undefined;
}

/** The links that other binders have to `rootId` (forks, plan copies), in the order of `list`. */
export function incomingLinks(list: readonly BinderSummary[], rootId: string): IncomingLink[] {
  const found: IncomingLink[] = [];
  for (const b of list) {
    if (b.rootId === rootId) continue;
    if (b.links.forkedFrom === rootId) found.push({ kind: "forked", rootId: b.rootId, branch: b.branch });
    if (b.links.copiedFrom.includes(rootId)) found.push({ kind: "copied", rootId: b.rootId, branch: b.branch });
  }
  return found;
}

/**
 * Every word of `query` must be in the repo, branch, PR or title, or be the start of a session id (case-insensitive).
 */
export function matchBinders(list: readonly BinderSummary[], query: string): BinderSummary[] {
  const terms = query.toLowerCase().split(/\s+/).filter((t) => t !== "");
  return terms.length === 0 ? [...list] : list.filter((b) => terms.every((t) => b.haystack.includes(t) || b.ids.some((id) => id.startsWith(t))));
}

// ---------------------------------------------------------------------------------------------------------------------
// One binder

/** Changes when a binder's events do; empty without events. */
export function stampOf(dir: string): string {
  try {
    const stat = statSync(join(dir, "events.jsonl"));
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "";
  }
}

/** A binder as its own files tell it. */
export interface BinderContent extends BinderFacts {
  rootId: string;
  dir: string;
  manifest: Manifest | undefined;
  events: readonly BinderEvent[];
  d: Derived;
  /** The step (as it was when the event was written) that each event is about. */
  stepOf: Map<BinderEvent, StepRun>;
  artifactCount: number;
  /** The links that other binders have to this one, read with the binder. */
  linkedFrom: IncomingLink[];
}

/** A binder with Pi's session files. */
export interface BinderModel extends BinderContent {
  /** The session files of the binder: user messages, the active paths, telemetry. Read when the binder is loaded. */
  sessions: SessionIndex;
}

/** The binder of a root session, or undefined when the folder has neither a manifest nor events. */
export function loadBinderModel(storageDir: string, rootId: string): BinderModel | undefined {
  const content = loadBinderContent(storageDir, rootId);
  return content && { ...content, sessions: buildSessionIndex({ rootId, manifest: content.manifest, events: content.events }) };
}

/** Like `loadBinderModel`, without the session files, which can be large. */
export function loadBinderContent(storageDir: string, rootId: string): BinderContent | undefined {
  const dir = binderDir(storageDir, rootId);
  const manifest = readManifest(dir);
  if (!manifest && !existsSync(join(dir, "events.jsonl"))) return undefined;
  const events = readEvents(dir);
  const d = deriveCached(events);
  const stepOf = new Map<BinderEvent, StepRun>();
  for (const run of d.steps) for (const event of run.history) stepOf.set(event, run);
  return {
    ...factsOf(d),
    rootId,
    dir,
    manifest,
    events,
    d,
    stepOf,
    artifactCount: events.reduce((n, e) => n + (e.artifacts?.length ?? 0), 0),
    linkedFrom: incomingLinks(listBinders(storageDir), rootId),
  };
}
