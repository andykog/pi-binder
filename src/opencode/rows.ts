import { closeSync, openSync, readSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { TabId } from "../config.ts";
import type { FindingView, ItemView, RecordType, StepRun } from "../derive.ts";
import type { BinderEvent, StoredArtifact } from "../store.ts";
import { planTitle } from "../tools/format.ts";
import { titleOf } from "../tools/validate.ts";
import { ACTIONS, CHANGE_GLYPHS, RECORDS, STATE_COLORS, STATUS, statusSlots, VERIFICATION } from "../view/labels.ts";
import { needsAction } from "../view/model.ts";
import type { BinderContent, BinderSummary } from "../view/model.ts";
import { AUTHOR_COLORS, authorLabel, authorName, formatSize, oneLine, severityColor } from "../view/style.ts";
import type { Clock } from "../view/style.ts";

/**
 * What the OpenCode viewer shows, as data: the items of each tab, and the rows they make with some of them open. `viewer.tsx` draws it.
 */

export interface Span {
  text: string;
  color?: ThemeColor | undefined;
  bold?: boolean;
}

/** Where a link goes. */
export type Target =
  | { type: "event"; id: string }
  | { type: "step"; index: number }
  | { type: "file"; path: string; line?: number | undefined }
  | { type: "url"; url: string }
  | { type: "binder"; rootId: string };

export interface Item {
  /** Unique in its tab. */
  key: string;
  /** What a link to it names: `event:<id>` or `step:<index>`. */
  ref?: string;
  /** A heading can't be selected. */
  kind: "entry" | "link" | "heading";
  title: Span[];
  /** At the right end of the row. */
  right?: Span[];
  /** Shown when the item is open: Markdown, then plain lines, then a dim line of facts, then the items inside. */
  body?: string;
  lines?: () => string[];
  meta?: string;
  children?: Item[];
  /** Open until the user closes it. */
  open?: boolean;
  /** What `Enter` on a link does. */
  target?: Target;
  /** The file that `e`, `o` and `y` work on. */
  file?: { path: string; line?: number | undefined };
}

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);
const int = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) ? value : undefined);
const dim = (text: string): Span => ({ text, color: "dim" });
const heading = (key: string, text: string, dimmed = false): Item => ({ key, kind: "heading", title: [dimmed ? dim(text) : { text, bold: true }] });
const link = (key: string, text: string, target: Target): Item => ({
  key,
  kind: "link",
  title: [dim("→ "), { text: oneLine(text), color: "mdLink" }],
  target,
  ...(target.type === "file" ? { file: { path: target.path, line: target.line } } : {}),
});
const joined = (parts: readonly (string | undefined)[]): string => parts.filter((x) => x !== undefined && x !== "").join(" · ");

/** `1 Store`, or the title alone when it has its number in it (`Step 1: Store`). */
export const stepLabel = (n: number, title: string): string => (new RegExp(`\\b${n}\\b`).test(title) ? title : `${n} ${title}`);

/** Text as it may go to the terminal: without colors and other control characters, which could come from a PR comment or a log. Line ends stay. */
export const printed = (text: string): string =>
  text
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replaceAll("\t", "  ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");

// ---------------------------------------------------------------------------------------------------------------------
// Artifacts

const PREVIEW_BYTES = 8 * 1024;
const PREVIEW_LINES = 12;

/** The first lines of a text file, or why there are none. */
export function previewLines(file: string): string[] {
  let head: Buffer;
  try {
    const fd = openSync(file, "r");
    try {
      const buffer = Buffer.alloc(PREVIEW_BYTES);
      head = buffer.subarray(0, readSync(fd, buffer, 0, PREVIEW_BYTES, 0));
    } finally {
      closeSync(fd);
    }
  } catch {
    return ["(file missing)"];
  }
  if (head.includes(0)) return ["(binary file: press o to open it)"];
  const lines = head.toString("utf8").replace(/\n$/, "").split(/\r?\n/);
  return lines.slice(0, PREVIEW_LINES).map(printed);
}

const artifactName = (a: StoredArtifact): string => a.path.replace(/^.*\//, "").replace(/^[0-9a-f]{12}-/, "");

// ---------------------------------------------------------------------------------------------------------------------
// The items of a binder

export function buildTabs(model: BinderContent, clock: Clock): Record<TabId, Item[]> {
  const { d, rootId } = model;
  const absolute = (path: string): string => (isAbsolute(path) ? path : resolve(model.manifest?.cwd ?? ".", path));

  const wordOf = (item: ItemView): string => (item.kind === "finding" ? (item.event.source ? "comment" : "finding") : item.kind === "verification" ? "check" : item.type);
  const titleOfItem = (item: ItemView): string => oneLine(titleOf(item.kind === "finding" ? item.latest : item.event)) || "(untitled)";
  const itemLink = (key: string, word: string, item: ItemView): Item => link(key, `${word}${wordOf(item)}: ${titleOfItem(item)}`, { type: "event", id: item.id });

  /** The step that an event names, as it was when the event was written. */
  const stepLink = (key: string, event: BinderEvent): Item[] => {
    const run = model.stepOf.get(event);
    if (!run) return [];
    const label = stepLabel(run.n, oneLine(run.title));
    return [link(key, /^step\b/i.test(label) ? label : `step ${label}`, { type: "step", index: d.steps.indexOf(run) })];
  };

  const artifact = (event: BinderEvent, a: StoredArtifact, i: number): Item => {
    const path = join(model.dir, a.path);
    return {
      key: `${event.id}:a${i}`,
      kind: "entry",
      title: [{ text: "❏ ", color: "muted" }, { text: artifactName(a) }, ...(a.caption ? [dim(` · ${oneLine(a.caption)}`)] : [])],
      right: [dim(formatSize(a.size))],
      lines: () => previewLines(path),
      file: { path },
    };
  };

  const metaOf = (event: BinderEvent, ...facts: (string | undefined)[]): string => {
    const head = str(event.head)?.slice(0, 7);
    return joined([clock.time(event.ts), authorName(event, rootId), ...facts, head && `head ${head}${event.dirty ? "+" : ""}`]);
  };

  /** What all entries have: the title in the author's color, the author, the artifacts. */
  const entry = (event: BinderEvent, look: { icon: string; color?: ThemeColor | undefined }, title: string, more: { state?: Span[]; facts?: (string | undefined)[]; body?: unknown; links?: Item[] } = {}): Item => {
    const author = authorName(event, rootId);
    const tone = event.author.kind === "agent" ? undefined : AUTHOR_COLORS[event.author.kind];
    const children = [...(more.links ?? []), ...(event.artifacts ?? []).map((a, i) => artifact(event, a, i))];
    const right = [...(more.state ?? []), ...(author ? [{ text: author, color: AUTHOR_COLORS[event.author.kind] }] : [])];
    const body = str(more.body)?.trim();
    return {
      key: event.id,
      ref: `event:${event.id}`,
      kind: "entry",
      title: [{ text: `${look.icon} `, color: look.color }, { text: oneLine(title), color: tone }],
      ...(right.length > 0 ? { right: right.flatMap((s, i) => (i > 0 ? [{ text: " " }, s] : [s])) } : {}),
      ...(body ? { body } : {}),
      meta: metaOf(event, ...(more.facts ?? [])),
      ...(children.length > 0 ? { children } : {}),
    };
  };

  const state = (name: string): Span => ({ text: name, color: STATE_COLORS[name] ?? "muted" });

  const findingEntry = (event: BinderEvent, text: BinderEvent = event): Item => {
    const view = d.byId.get(event.id);
    const finding = view?.kind === "finding" ? view : undefined;
    // A later version is an entry of the Timeline too; the state belongs to the first.
    const first = finding?.event === event;
    const severity = str(event.severity);
    const source = str(event.source);
    const file = str(event.file);
    const line = int(event.line);
    const url = str(event.url);
    const target = file === undefined ? undefined : { path: absolute(file), line };
    const item = entry(event, { icon: source ? "✉" : "⚑", color: source ? "accent" : (severityColor(severity) ?? "warning") }, `${source ? "Comment" : "Finding"}${first ? "" : " edited"}: ${titleOf(text) || "(untitled)"}`, {
      state: [...(severity ? [{ text: severity, color: severityColor(severity) }] : []), ...(first ? [state(finding.state)] : []), ...(first && finding.edited ? [dim("edited")] : [])],
      body: text.body,
      links: [
        ...(target ? [link(`${event.id}:file`, `${file}${line !== undefined ? `:${line}` : ""}`, { type: "file", ...target })] : []),
        ...stepLink(`${event.id}:step`, finding?.event ?? event),
        ...(url ? [link(`${event.id}:url`, url, { type: "url", url })] : []),
        ...(!first && finding ? [itemLink(`${event.id}:finding`, "", finding)] : []),
      ],
    });
    return target ? { ...item, file: target } : item;
  };

  const recordEntry = (event: BinderEvent): Item => {
    const look = RECORDS[event.type];
    const view = d.byId.get(event.id);
    const record = view?.kind === "record" ? view : undefined;
    const replaces = d.byId.get(str(event.replaces) ?? "");
    const replacedBy = d.byId.get(record?.replacedBy ?? "");
    const url = event.type === "pr" ? str(event.url) : undefined;
    const cites = Array.isArray(event.cites) ? event.cites.filter((c): c is string => typeof c === "string") : [];
    return entry(event, look ?? { icon: "·" }, `${look?.label ?? event.type}: ${titleOf(event) || "(untitled)"}`, {
      state: record && record.state !== "active" ? [state(record.state)] : [],
      body: event.body,
      links: [
        ...stepLink(`${event.id}:step`, event),
        ...(url ? [link(`${event.id}:url`, url, { type: "url", url })] : []),
        ...(replaces ? [itemLink(`${event.id}:replaces`, "replaces ", replaces)] : []),
        ...(replacedBy ? [itemLink(`${event.id}:replacedBy`, "replaced by ", replacedBy)] : []),
        ...cites.flatMap((cite, i) => {
          const item = d.byId.get(cite);
          return item ? [itemLink(`${event.id}:cite${i}`, "cites ", item)] : [];
        }),
      ],
    });
  };

  const checkEntry = (event: BinderEvent): Item => {
    const view = d.byId.get(event.id);
    const result = view?.kind === "verification" ? view.state : "fail";
    const look = VERIFICATION[result] ?? { icon: "✕", color: "dim" as const };
    return entry(event, look, `Check: ${titleOf(event) || "(untitled)"}`, { state: [state(result)], body: event.body, links: stepLink(`${event.id}:step`, event) });
  };

  const planEntry = (event: BinderEvent): Item => {
    const look = { icon: "▤", color: "mdHeading" as const };
    const rev = d.revisions.find((r) => r.event === event);
    if (!rev) return entry(event, look, "Plan revision");
    const first = rev.revision === 1;
    const changes = rev.changes.map((c) => `${CHANGE_GLYPHS[c.kind]} ${c.n} ${oneLine(c.title)}`);
    const summary = first ? (rev.steps.length > 0 ? `${rev.steps.length} step${rev.steps.length === 1 ? "" : "s"}` : "") : changes.length > 0 ? rev.changes.slice(0, 3).map((c) => `${CHANGE_GLYPHS[c.kind]} step ${c.n}`).join(", ") + (changes.length > 3 ? ", …" : "") : "text changed";
    const source = rev.copiedFrom?.root_session;
    return {
      ...entry(event, look, joined([`Plan revision ${rev.revision}`, summary]), { links: source ? [link(`${event.id}:copy`, `copied from binder ${source}`, { type: "binder", rootId: source })] : [] }),
      ...(changes.length > 0 ? { lines: () => changes } : {}),
    };
  };

  const updateEntry = (event: BinderEvent): Item => {
    const action = str(event.action) ?? "update";
    const look = ACTIONS[action];
    const commit = str(event.commit)?.slice(0, 7);
    const item = d.byId.get(str(event.about) ?? "");
    const n = int(event.step);
    const title = item ? `${look?.verb ?? action} ${wordOf(item)}: ${titleOfItem(item)}` : n !== undefined ? `Step ${n} ${look?.step ?? action}` : `Update: ${action}`;
    return entry(event, look ?? { icon: "·", color: "muted" }, joined([title, commit]), {
      body: event.note,
      links: item ? [itemLink(`${event.id}:about`, "", item)] : stepLink(`${event.id}:step`, event),
    });
  };

  const eventEntry = (event: BinderEvent): Item => {
    switch (event.type) {
      case "finding":
        return findingEntry(event);
      case "verification":
        return checkEntry(event);
      case "plan":
        return planEntry(event);
      case "update":
        return updateEntry(event);
      case "meta":
        return entry(event, { icon: "≡", color: "dim" }, `${event.key === "branch" ? "Branch" : String(event.key)}: ${str(event.value) ?? ""}`);
      default:
        return recordEntry(event);
    }
  };

  /** An item outside the Timeline: its updates are inside it. */
  const withThread = (item: Item, view: ItemView): Item => {
    const thread = view.updates.map((u): Item => {
      const look = ACTIONS[u.action];
      const title = u.action === "reply" ? `Reply: ${oneLine(u.note ?? "")}` : joined([look ? look.step.charAt(0).toUpperCase() + look.step.slice(1) : u.action, u.commit?.slice(0, 7)]);
      const row = entry(u.event, look ?? { icon: "·" }, view.kind === "finding" && u.action === "resolve" ? title.replace("Done", "Resolved") : title, { body: u.note });
      return { ...row, key: `thread:${row.key}` };
    });
    return { ...item, children: [...(item.children ?? []), ...thread] };
  };

  // -- Timeline: every event, in file order (the order they were written).
  const timeline: Item[] = [];
  const forked = model.manifest?.forked_from;
  if (forked) timeline.push(link("forked_from", `forked from binder ${forked}`, { type: "binder", rootId: forked }));
  for (const from of model.linkedFrom) timeline.push(link(`linked:${from.kind}:${from.rootId}`, `binder ${from.rootId} ${from.kind === "forked" ? "was forked from this one" : "copied this plan"}`, { type: "binder", rootId: from.rootId }));
  let day: string | undefined;
  for (const event of model.events) {
    if (event.type === "meta" && event.key === "session") continue;
    if (clock.day(event.ts) !== day) {
      day = clock.day(event.ts);
      timeline.push(heading(`day:${event.id}`, `── ${clock.dayLabel(event.ts)} ──`, true));
    }
    timeline.push(eventEntry(event));
  }

  // -- Plan
  const plan: Item[] = [];
  const latest = d.revisions.at(-1);
  if (latest) {
    plan.push(heading("head", `revision ${latest.revision} of ${d.revisions.length} · ${clock.dayLabel(latest.event.ts)} ${clock.time(latest.event.ts)} · ${authorLabel(latest.event)}`, true));
    const text = latest.markdown.trim();
    if (text !== "") {
      const title = planTitle(text);
      const [first = "", ...rest] = text.split(/\r?\n/);
      // The row has the title already.
      const body = first.replace(/^#{1,6}\s+/, "").replace(/\s+#+\s*$/, "").trim() === title ? rest.join("\n").trim() : text;
      plan.push({ key: "intro", kind: "entry", title: [{ text: "▤ ", color: "mdHeading" }, { text: title, bold: true }], open: true, ...(body ? { body } : {}) });
    }
    for (const run of d.currentSteps) {
      const look = STATUS[run.status];
      const note = run.status === "blocked" || run.status === "cancelled" ? run.statusUpdate?.note?.trim() : undefined;
      plan.push({
        key: `step:${run.n}`,
        kind: "entry",
        title: [{ text: `${look.icon} `, color: look.color }, { text: stepLabel(run.n, oneLine(run.title)), bold: true }],
        right: [{ text: look.text, color: look.color }],
        open: true,
        ...(note ? { meta: oneLine(note) } : {}),
        ...(run.description?.trim() ? { body: run.description.trim() } : {}),
      });
    }
  }

  // -- Steps
  const stepItem = (run: StepRun): Item => {
    const index = d.steps.indexOf(run);
    const look = STATUS[run.status];
    const deviations = run.history.filter((e) => e.type === "deviation" && d.byId.get(e.id)?.state === "active").length;
    const check = run.verification;
    const checkLook = check && (VERIFICATION[check.state] ?? VERIFICATION.fail!);
    const commit = run.statusUpdate?.commit?.slice(0, 7);
    const right: Span[][] = [
      ...(deviations > 0 ? [[{ text: `${RECORDS.deviation!.icon} ${deviations}`, color: RECORDS.deviation!.color }]] : []),
      ...(check && checkLook ? [[{ text: checkLook.icon, color: checkLook.color }, dim(` ${oneLine(titleOf(check.event)).slice(0, 24) || "check"}`)]] : []),
      ...(run.endReason ? [[dim(`${run.endReason} in rev ${run.endedBy}`)]] : [[{ text: look.text, color: look.color }]]),
    ];
    return {
      key: `step:${index}`,
      ref: `step:${index}`,
      kind: "entry",
      title: [{ text: `${look.icon} `, color: look.color }, { text: stepLabel(run.n, oneLine(run.title)) }],
      right: right.flatMap((spans, i) => (i > 0 ? [{ text: "  " }, ...spans] : spans)),
      ...(run.description?.trim() ? { body: run.description.trim() } : {}),
      meta: joined([look.text, commit && `commit ${commit}`, run.statusUpdate?.note && oneLine(run.statusUpdate.note), `since revision ${run.startedBy}`]),
      children: run.history.map((event) => {
        const row = eventEntry(event);
        return { ...row, key: `history:${index}:${row.key}`, ...(row.children ? { children: row.children.map((c) => ({ ...c, key: `history:${index}:${c.key}` })) } : {}) };
      }),
    };
  };
  const steps = d.currentSteps.map(stepItem);
  if (d.earlierSteps.length > 0) steps.push(heading("earlier", `Earlier steps (${d.earlierSteps.length})`), ...d.earlierSteps.map(stepItem));

  // -- Findings: the ones that need action first, comments of one thread together.
  const findingItem = (f: FindingView): Item => ({ ...withThread(findingEntry(f.event, f.latest), f), ref: `event:${f.id}` });
  const threadKey = (f: FindingView): string => (str(f.event.source) && str(f.event.thread)) || f.id;
  const byThread = (list: FindingView[]): Item[] => {
    const threads = new Map<string, FindingView[]>();
    for (const f of list) threads.set(threadKey(f), [...(threads.get(threadKey(f)) ?? []), f]);
    return [...threads.values()].flat().map(findingItem);
  };
  const open = d.findings.filter(needsAction);
  const closed = d.findings.filter((f) => !needsAction(f));
  const findings = [
    ...(open.length > 0 ? [heading("open", `Open (${open.length})`), ...byThread(open)] : []),
    ...(closed.length > 0 ? [heading("closed", `Closed (${closed.length})`), ...byThread(closed)] : []),
  ];

  // -- Records: each type under its heading, then the ones that no longer hold.
  const HEADINGS: Record<RecordType, string> = { requirement: "Requirements", decision: "Decisions", deviation: "Deviations", note: "Notes", pr: "PRs" };
  const records: Item[] = [];
  for (const [type, title] of Object.entries(HEADINGS)) {
    const list = d.records.filter((r) => r.type === type && r.state === "active");
    if (list.length > 0) records.push(heading(type, title), ...list.map((r) => withThread(recordEntry(r.event), r)));
  }
  const old = d.records.filter((r) => r.state !== "active");
  if (old.length > 0) records.push(heading("old", "Replaced or cancelled"), ...old.map((r) => withThread(recordEntry(r.event), r)));

  // -- Artifacts
  const artifacts = model.events.flatMap((event) =>
    (event.artifacts ?? []).map((a, i): Item => {
      const owner = eventEntry(event).title.map((s) => s.text).join("");
      return { ...artifact(event, a, i), meta: metaOf(event), children: [link(`${event.id}:a${i}:event`, owner, { type: "event", id: event.id })] };
    }),
  );

  const orNone = (items: Item[], text: string): Item[] => (items.length > 0 ? items : [heading("none", text, true)]);
  return {
    timeline: orNone(timeline, "Nothing recorded yet."),
    plan: orNone(plan, "No plan."),
    steps: orNone(steps, "No steps."),
    findings: orNone(findings, "No findings."),
    records: orNone(records, "No records."),
    artifacts: orNone(artifacts, "No artifacts."),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The binder list

const REPO_WIDTH = 18;

/** The binders as rows: date, repo, title, and the status slots of Pi's list. */
export function buildList(list: readonly BinderSummary[], clock: Clock, currentRootId: string | undefined): Item[] {
  if (list.length === 0) return [heading("none", "No binders.", true)];
  const width = Math.min(REPO_WIDTH, Math.max(...list.map((b) => b.repo.length)));
  return list.map((b) => ({
    key: b.rootId,
    kind: "entry",
    title: [
      { text: b.rootId === currentRootId ? "● " : "  ", color: "accent" },
      dim(`${clock.day(b.startedAt)}  `),
      { text: `${b.repo.slice(0, width).padEnd(width)}  `, color: "muted" },
      b.title ? { text: oneLine(b.title) } : dim("(untitled)"),
    ],
    right: [
      ...statusSlots(b).filter((s) => s.text !== "").flatMap((s) => [{ text: " " }, { text: s.text, color: s.color }]),
      ...(b.prNumber !== undefined ? [{ text: ` #${b.prNumber}`, color: "accent" as const }] : []),
    ],
    target: { type: "binder", rootId: b.rootId },
  }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Rows

export interface Row {
  key: string;
  item: Item;
  depth: number;
  open: boolean;
  /** Has something to open. */
  openable: boolean;
}

export const isOpenable = (item: Item): boolean => item.kind === "entry" && (item.body !== undefined || item.lines !== undefined || item.meta !== undefined || (item.children?.length ?? 0) > 0);

const textOf = (item: Item): string => [...item.title, ...(item.right ?? [])].map((s) => s.text).join("") + `\n${item.body ?? ""}\n${item.meta ?? ""}\n${(item.children ?? []).map(textOf).join("\n")}`;

/** The items whose text, inside included, has all words of the query. A heading stays when an item under it does. */
export function search(items: readonly Item[], query: string): Item[] {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w !== "");
  if (words.length === 0) return [...items];
  const out: Item[] = [];
  let head: Item | undefined;
  for (const item of items) {
    if (item.kind === "heading") {
      head = item;
      continue;
    }
    const text = textOf(item).toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    if (head) out.push(head);
    head = undefined;
    out.push(item);
  }
  return out.length > 0 ? out : [heading("none", "No matches.", true)];
}

/**
 * The rows of a list with some items open. A row that did not change is the same object as before, so the screen keeps what it drew.
 */
export class Rows {
  private last = new Map<string, Row>();

  /** `toggled`: the items that the user opened or closed, against how they start. */
  layout(items: readonly Item[], toggled: ReadonlySet<string>): Row[] {
    const rows: Row[] = [];
    const next = new Map<string, Row>();
    const add = (item: Item, depth: number): void => {
      const openable = isOpenable(item);
      const open = openable && (item.open ?? false) !== toggled.has(item.key);
      const before = this.last.get(item.key);
      const row = before && before.item === item && before.open === open && before.depth === depth ? before : { key: item.key, item, depth, open, openable };
      next.set(item.key, row);
      rows.push(row);
      if (open) for (const child of item.children ?? []) add(child, depth + 1);
    };
    for (const item of items) add(item, 0);
    this.last = next;
    return rows;
  }
}
