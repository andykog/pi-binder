import { deriveCached, latestMeta } from "../derive.ts";
import type { Derived, FindingView, ItemView, RecordView, StepRun, Update, VerificationView } from "../derive.ts";
import { statusLabel } from "../plan.ts";
import type { Binder, BinderEvent } from "../store.ts";
import { authorLabel, clip, planTitle, shortTime } from "./format.ts";
import { compact, titleOf } from "./validate.ts";

// ---------------------------------------------------------------------------------------------------------------------
// Shared pieces for binder_get and binder_get_report

export interface ArtifactData {
  /** Absolute path of the stored file. */
  path: string;
  caption?: string;
  size: number;
  /** The event it belongs to. */
  event: string;
}

export function artifactsOf(binder: Binder, events: readonly BinderEvent[]): ArtifactData[] {
  return events.flatMap((event) =>
    (event.artifacts ?? []).map((a) => ({ path: binder.artifactPath(a), ...(a.caption ? { caption: a.caption } : {}), size: a.size, event: event.id })),
  );
}

export interface UpdateData {
  id: string;
  action: string;
  note?: string;
  commit?: string;
  author: string;
  ts: string;
}

export function updateData(u: Update): UpdateData {
  return {
    id: u.event.id,
    action: u.action,
    ...(u.note !== undefined ? { note: u.note } : {}),
    ...(u.commit !== undefined ? { commit: u.commit } : {}),
    author: authorLabel(u.author),
    ts: u.event.ts,
  };
}

export const updateLine = (u: UpdateData): string => `- ${shortTime(u.ts)} ${u.action} · ${u.author}${u.commit ? ` · ${u.commit}` : ""}${u.note ? `: ${u.note}` : ""}`;

export const artifactLine = (a: ArtifactData): string => `- ${a.path}${a.caption ? ` — ${a.caption}` : ""} (${a.size} bytes, ${a.event})`;

export const stateOf = (item: ItemView): string => (item.kind === "record" && item.state === "replaced" ? `replaced by ${item.replacedBy}` : item.state);

/** Every event of an item that can carry artifacts: its versions and its updates. */
function eventsOfItem(item: ItemView): BinderEvent[] {
  const own = item.kind === "finding" ? item.versions : [item.event];
  return [...own, ...item.updates.map((u) => u.event)];
}

// ---------------------------------------------------------------------------------------------------------------------
// binder_get

export interface GetData {
  id: string;
  type: string;
  /** The state of the item (`open`, `pass`, `active`, ...); none for plan revisions, updates and meta. */
  state?: string;
  event: BinderEvent;
  /** For a finding: how many versions the source gave it. */
  versions?: number;
  updates: UpdateData[];
  artifacts: ArtifactData[];
}

const SKIP_FIELDS = new Set(["id", "type", "title", "body", "markdown", "ts", "session", "entry", "recorded_by", "author", "artifacts", "steps"]);

const scalar = (v: unknown): string | undefined => {
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")) return v.join(", ");
  return undefined;
};

export function getItem(binder: Binder, id: string): { text: string; data: GetData } | undefined {
  const events = binder.events();
  const event = events.find((e) => e.id === id);
  if (!event) return undefined;
  const d = deriveCached(events);
  const item = d.byId.get(id);
  const updates = (item?.updates ?? []).map(updateData);
  const artifacts = artifactsOf(binder, item ? eventsOfItem(item) : [event]);
  const state = item ? stateOf(item) : undefined;
  const versions = item?.kind === "finding" && item.versions.length > 1 ? item.versions.length : undefined;
  const data: GetData = {
    id,
    type: event.type,
    ...(state !== undefined ? { state } : {}),
    event: { ...event, ...(event.artifacts ? { artifacts: event.artifacts.map((a) => ({ ...a, path: binder.artifactPath(a) })) } : {}) },
    ...(versions !== undefined ? { versions } : {}),
    updates,
    artifacts,
  };

  const lines = [`${id} ${event.type}${state ? ` · ${state}` : ""}${versions ? ` · ${versions} versions` : ""}`];
  const title = titleOf(event);
  if (title) lines.push(`Title: ${title}`);
  lines.push(`By ${authorLabel(event.author)}, ${shortTime(event.ts)}${event.head ? `, head ${event.head.slice(0, 7)}${event.dirty ? "+" : ""}` : ""}`);
  const fields = Object.entries(event)
    .filter(([key]) => !SKIP_FIELDS.has(key))
    .map(([key, value]) => [key, scalar(value)] as const)
    .filter((pair): pair is readonly [string, string] => pair[1] !== undefined && pair[1] !== "");
  if (fields.length > 0) lines.push(fields.map(([k, v]) => `${k}: ${v}`).join(" · "));
  if (Array.isArray(event.steps)) lines.push(...(event.steps as { n: number; title: string }[]).map((s) => `step ${s.n} ${s.title}`));
  const text = typeof event.body === "string" ? event.body : typeof event.markdown === "string" ? event.markdown : "";
  if (text !== "") lines.push("", text);
  if (updates.length > 0) lines.push("", "Updates:", ...updates.map(updateLine));
  if (artifacts.length > 0) lines.push("", "Artifacts:", ...artifacts.map(artifactLine));
  return { text: lines.join("\n"), data };
}

// ---------------------------------------------------------------------------------------------------------------------
// binder_get_report

interface ReportItem {
  id: string;
  title: string;
  body?: string;
  state: string;
  author: string;
  ts: string;
  [key: string]: unknown;
}


function itemBase(item: ItemView, event: BinderEvent): ReportItem {
  const body = typeof event.body === "string" && event.body !== "" ? event.body : undefined;
  return { id: item.id, title: titleOf(event), ...(body ? { body } : {}), state: stateOf(item), author: authorLabel(event.author), ts: event.ts };
}

function findingData(binder: Binder, f: FindingView) {
  const e = f.latest;
  return {
    ...itemBase(f, e),
    ...compact({ severity: e.severity, file: e.file, line: e.line, step: e.step, source: e.source, external_id: e.external_id, url: e.url, thread: e.thread, commit: e.commit }),
    edited: f.edited,
    updates: f.updates.map(updateData),
    artifacts: artifactsOf(binder, eventsOfItem(f)),
  };
}

function verificationData(binder: Binder, v: VerificationView) {
  const e = v.event;
  return {
    ...itemBase(v, e),
    result: e.result,
    ...compact({ step: e.step, commit: e.commit }),
    updates: v.updates.map(updateData),
    artifacts: artifactsOf(binder, eventsOfItem(v)),
  };
}

function recordData(binder: Binder, r: RecordView) {
  const e = r.event;
  return {
    ...itemBase(r, e),
    type: r.type,
    ...compact({ step: e.step, replaces: e.replaces }),
    ...(Array.isArray(e.cites) && e.cites.length > 0 ? { cites: e.cites } : {}),
    updates: r.updates.map(updateData),
    artifacts: artifactsOf(binder, eventsOfItem(r)),
  };
}

function stepData(run: StepRun) {
  const note = run.statusUpdate?.note;
  const v = run.verification;
  return {
    n: run.n,
    title: run.title,
    ...compact({ description: run.description, commit: run.statusUpdate?.commit, note }),
    status: run.status,
    verification: v ? { id: v.id, title: titleOf(v.event), result: v.state } : null,
  };
}

/** The line of a deviation in `binder_status`, and the entry in the report. */
export function deviationData(d: Derived, binder: Binder) {
  return d.deviations.map((dev) => {
    if (dev.kind === "record") return { kind: "record" as const, ...recordData(binder, dev.record) };
    if (dev.kind === "cancelled") return { kind: "cancelled" as const, step: dev.step.n, title: dev.step.title, note: dev.note };
    const changes = dev.revision.changes.map((c) => `${{ added: "+", removed: "−", reset: "↻", description: "~" }[c.kind]}${c.n}`).join(" ");
    return { kind: "revision" as const, revision: dev.revision.revision, changes };
  });
}

export type ReportDeviation = ReturnType<typeof deviationData>[number];

export function deviationLine(dev: ReportDeviation): string {
  if (dev.kind === "record") return `${dev.id} ${dev.title}`;
  if (dev.kind === "cancelled") return `step ${dev.step} ${dev.title} cancelled${dev.note ? `: ${dev.note}` : ""}`;
  return `plan revision ${dev.revision} changed after work began${dev.changes ? ` (${dev.changes})` : ""}`;
}

export function buildReport(binder: Binder): { text: string; data: Record<string, unknown> } {
  const events = binder.events();
  const d = deriveCached(events);
  const manifest = binder.manifest();
  const current = d.revisions.at(-1);
  const metaValue = (key: string) => {
    const e = latestMeta(d, key);
    return typeof e?.value === "string" ? e.value : undefined;
  };
  const links = {
    forked_from: manifest?.forked_from ?? null,
    copied_from: (d.meta.get("copied_from") ?? []).map((e) => e.value).filter((v): v is string => typeof v === "string"),
    related: (d.meta.get("related") ?? []).map((e) => e.value).filter((v): v is string => typeof v === "string"),
  };

  const steps = d.currentSteps.map(stepData);
  const deviations = deviationData(d, binder);
  const findings = d.findings.map((f) => findingData(binder, f));
  const verifications = d.verifications.map((v) => verificationData(binder, v));
  const records = d.records.map((r) => recordData(binder, r));
  const artifacts = artifactsOf(binder, events);
  const data = {
    title: metaValue("title") ?? (current ? planTitle(current.markdown) : null),
    plan_revision: current?.revision ?? null,
    steps,
    deviations,
    findings,
    verifications,
    records,
    artifacts,
    links,
    branch: metaValue("branch") ?? null,
    pr: metaValue("pr") ?? null,
  };

  const out: string[] = [`# Binder report${data.title ? `: ${data.title}` : ""}`];
  const section = (heading: string, lines: string[], empty: string) => out.push("", `## ${heading}`, "", ...(lines.length > 0 ? lines : [empty]));

  section(
    current ? `Steps (plan revision ${current.revision})` : "Steps",
    steps.flatMap((s) => [
      `### ${s.n} ${s.title} · ${statusLabel(s.status)}`,
      ...(s.description ? [s.description] : []),
      ...(s.commit ? [`Commit: ${s.commit}`] : []),
      ...(s.note ? [`Note: ${s.note}`] : []),
      ...(s.verification ? [`Latest verification: ${s.verification.id} ${s.verification.title} (${s.verification.result})`] : []),
      "",
    ]),
    current ? "No steps." : "No plan.",
  );
  section(
    "Deviations from the plan",
    deviations.flatMap((dev) => (dev.kind === "record" ? [`### ${deviationLine(dev)}`, ...(dev.body ? [dev.body] : []), ""] : [`- ${deviationLine(dev)}`])),
    "None.",
  );
  section(
    "Findings",
    findings.flatMap((f) => [
      `### ${f.id} ${f.title} · ${f.state}${f.severity ? ` · ${f.severity}` : ""}`,
      [
        typeof f.file === "string" ? (typeof f.line === "number" ? `${f.file}:${f.line}` : f.file) : undefined,
        f.step !== undefined ? `step ${String(f.step)}` : undefined,
        f.source ? `${String(f.source)}${f.external_id ? ` ${String(f.external_id)}` : ""}` : undefined,
        f.url ? String(f.url) : undefined,
        f.thread ? `thread ${String(f.thread)}` : undefined,
        `by ${f.author}`,
        f.edited ? "edited" : undefined,
      ]
        .filter(Boolean)
        .join(" · "),
      ...(f.body ? ["", f.body] : []),
      ...(f.updates.length > 0 ? ["", "Thread:", ...f.updates.map(updateLine)] : []),
      "",
    ]),
    "None.",
  );
  section(
    "Verifications",
    verifications.flatMap((v) =>
      v.state === "cancelled"
        ? [`- ${v.id} ${v.title} · was ${String(v.result)} · cancelled${v.updates.at(-1)?.note ? `: ${v.updates.at(-1)!.note}` : ""}`]
        : [`### ${v.id} ${v.title} · ${String(v.result)}${v.step !== undefined ? ` · step ${String(v.step)}` : ""}`, ...(v.body ? [v.body] : []), ""],
    ),
    "None.",
  );
  const active = records.filter((r) => r.state === "active" && r.type !== "deviation");
  for (const type of ["requirement", "decision", "note", "report"] as const) {
    const list = active.filter((r) => r.type === type);
    if (list.length > 0) section(`${type[0]!.toUpperCase()}${type.slice(1)}s`, list.flatMap((r) => [`### ${r.id} ${r.title}`, ...(r.body ? [r.body] : []), ""]), "");
  }
  const gone = records.filter((r) => r.state !== "active");
  if (gone.length > 0) section("Cancelled and replaced records", gone.map((r) => `- ${r.id} ${r.type} ${r.title} · ${r.state}${r.updates.at(-1)?.note ? `: ${r.updates.at(-1)!.note}` : ""}`), "");
  section("Artifacts", artifacts.map(artifactLine), "None.");
  section(
    "Links",
    [
      ...(links.forked_from ? [`- forked from ${links.forked_from}`] : []),
      ...links.copied_from.map((id) => `- plan copied from ${id}`),
      ...links.related.map((id) => `- related ${id}`),
      ...(data.branch ? [`- branch ${data.branch}`] : []),
      ...(data.pr ? [`- PR ${data.pr}`] : []),
    ],
    "None.",
  );
  return { text: out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd(), data };
}

/** A short one-line description used by the status list. */
export const itemLine = (id: string, title: string, extra: (string | undefined)[] = []): string => [`${id} ${clip(title)}`, ...extra].filter(Boolean).join(" · ");
