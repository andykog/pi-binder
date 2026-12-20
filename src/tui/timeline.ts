import { resolve } from "node:path";
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { FindingView, ItemView } from "../derive.ts";
import { telemetryItems } from "../session-read.ts";
import type { TelemetryGroup, TelemetryItem, UserMessage } from "../session-read.ts";
import type { BinderEvent } from "../store.ts";
import { titleOf } from "../tools/validate.ts";
import { artifactNode, artifactTrail } from "./artifacts.ts";
import type { BinderModel } from "./model.ts";
import type { Body, LinkTarget, Node } from "./rows.ts";
import { AUTHOR_COLORS, authorName, authorTag, dim, oneLine, severityColor, severityText, toned } from "./style.ts";
import type { Clock, Palette } from "./style.ts";

/** The Timeline tab: every event is an entry, in file order (the order they were written). */

export interface TimelineEnv {
  model: BinderModel;
  palette: Palette;
  clock: Clock;
  /** The Timeline shows the telemetry of the session files under the events (the `t` key). */
  telemetry?: boolean;
}

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);
const int = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) ? value : undefined);
const markdown = (text: unknown): Body | undefined => (str(text) !== undefined ? { markdown: (text as string).trim() } : undefined);

const STATE_COLORS: Record<string, ThemeColor> = {
  open: "warning",
  blocked: "error",
  resolved: "success",
  cancelled: "dim",
  replaced: "dim",
  pass: "success",
  fail: "error",
};

const RECORDS: Record<string, { icon: string; color: ThemeColor; label: string }> = {
  requirement: { icon: "◆", color: "accent", label: "Requirement" },
  decision: { icon: "◈", color: "accent", label: "Decision" },
  note: { icon: "·", color: "muted", label: "Note" },
  report: { icon: "▣", color: "muted", label: "Report" },
  deviation: { icon: "⇄", color: "warning", label: "Deviation" },
  pr: { icon: "↗", color: "accent", label: "PR" },
};

export const ACTIONS: Record<string, { verb: string; step: string; icon: string; color: ThemeColor }> = {
  start: { verb: "Started", step: "started", icon: "●", color: "warning" },
  resolve: { verb: "Resolved", step: "done", icon: "✓", color: "success" },
  block: { verb: "Blocked", step: "blocked", icon: "⊘", color: "warning" },
  cancel: { verb: "Cancelled", step: "cancelled", icon: "✕", color: "dim" },
  reopen: { verb: "Reopened", step: "reopened", icon: "↺", color: "warning" },
  reply: { verb: "Reply on", step: "reply", icon: "↩", color: "muted" },
};

/** The mark of each kind of step change in a plan revision. */
export const CHANGE_GLYPHS = { added: "+", removed: "−", reset: "↻", description: "~" } as const;

/** `head 9f8e7d6`, with `+` when the tree was dirty, and `head = commit` when it is the commit the item is about. */
function headText(event: BinderEvent): string | undefined {
  if (!event.head) return undefined;
  const head = event.head.slice(0, 7);
  const commit = str(event.commit);
  const same = commit !== undefined && (commit.startsWith(head) || event.head.startsWith(commit));
  if (same && !event.dirty) return "head = commit";
  return `head ${head}${event.dirty ? "+" : ""}`;
}

/** The same node with `prefix` in front of every key, so that an event can show twice in one tree. */
export function rekey(node: Node, prefix: string): Node {
  return {
    ...node,
    key: prefix + node.key,
    ...(node.children ? { children: node.children.map((c) => rekey(c, prefix)) } : {}),
    ...(node.attached ? { attached: node.attached.map((c) => rekey(c, prefix)) } : {}),
  };
}

/** The node without the link rows that `drop` picks, also in the rows below it. */
export function withoutLinks(node: Node, drop: (target: NonNullable<Node["link"]>) => boolean): Node {
  if (!node.children) return node;
  return { ...node, children: node.children.filter((c) => !(c.link && drop(c.link))).map((c) => withoutLinks(c, drop)) };
}

/** Rows that Timeline, Steps and Findings share: one builder per kind of event, so every tab shows an event the same way. */
export function createEntries({ model, palette: p, clock }: TimelineEnv) {
  const { d, rootId } = model;
  const runIndex = new Map(d.steps.map((run, i) => [run, i]));

  const stateText = (state: string): string => p.fg(STATE_COLORS[state] ?? "muted", state);

  const link = (key: string, text: string, target: LinkTarget, label: string): Node => ({
    key,
    kind: "link",
    icon: dim(p, "→"),
    title: p.fg("mdLink", oneLine(text)),
    link: target,
    linkLabel: label,
  });

  const stepLink = (event: BinderEvent, n: number): Node => {
    const run = model.stepOf.get(event);
    const index = run ? runIndex.get(run) : undefined;
    return link(`${event.id}:step`, `step ${n}${run ? ` ${run.title}` : ""}`, { type: "step", n, ...(index !== undefined ? { run: index } : {}) }, "step");
  };

  /** The word the type filter and the titles use for an event. */
  const typeWord = (event: BinderEvent): string => (event.type === "finding" ? (str(event.source) ? "comment" : "finding") : event.type === "verification" ? "check" : event.type);

  /** A file of the finding: relative to the folder the binder was started in. */
  const absolute = (file: string): string => resolve(model.manifest?.cwd ?? "", file);

  const titleOfItem = (item: ItemView): string => oneLine(titleOf(item.event)) || "(untitled)";
  const wordOf = (item: ItemView): string =>
    item.kind === "finding" ? (item.event.source ? "comment" : "finding") : item.kind === "verification" ? "check" : item.type;

  const artifactNodes = (event: BinderEvent): Node[] => (event.artifacts ?? []).map((a, i) => artifactNode({ palette: p, dir: model.dir }, event, a, i));

  const CITE = /^session:([^#]+)#(.+)$/;

  /** `cites` of `session:<id>#<entry>`: the message or tool call in telemetry. Dim, with the reason, when it is not there. */
  const sessionLink = (key: string, cite: string): Node | undefined => {
    const match = CITE.exec(cite);
    if (!match) return undefined;
    const [, id, entryId] = match as unknown as [string, string, string];
    const session = model.sessions.byId.get(id);
    const userMessage = model.sessions.messageById.get(entryId);
    if (userMessage && userMessage.session.id === id) {
      return link(key, `cites message: ${oneLine(userMessage.text).slice(0, 120)}`, { type: "message", id: userMessage.id }, "message");
    }
    const entry = session?.data?.byId.get(entryId);
    const first = session && entry ? telemetryItems(session, entry)[0] : undefined;
    // Found only when telemetry shows it: an off-branch entry, a copy or a binder call has no line to go to.
    const shown = first !== undefined && model.sessions.placed(model.events).has(first.key);
    const target: LinkTarget = { type: "session", session: id, entry: entryId, missing: !shown };
    if (first && shown) return link(key, `cites ${first.kind === "assistant" ? "assistant message" : "tool call"}: ${first.title}`, target, "telemetry");
    const why = session?.data ? "not found" : "missing";
    return { ...link(key, "", target, "telemetry"), title: dim(p, oneLine(`cites session ${id.slice(0, 8)}#${entryId} (${why})`)) };
  };

  /** A user message of a session file, as a Timeline entry. A child's task and steers come from its parent agent. */
  const messageNode = (m: UserMessage): Node => {
    const human = m.kind === "user";
    const word = { user: "Message", task: "Task", steer: "Steer", unknown: "Steer" }[m.kind];
    const sender = m.kind === "unknown" ? "unknown sender" : m.sender && !m.sender.isRoot ? m.sender.name : undefined;
    const name = human ? "User" : sender;
    const color = human ? AUTHOR_COLORS.human : m.kind === "unknown" ? "muted" : AUTHOR_COLORS.agent;
    const head = `${word}${human ? "" : ` for ${m.session.name}`}`;
    const title = `${head}: ${oneLine(m.text)}`;
    const hasBody = m.text.includes("\n") || m.text.length > 70;
    const tone = (text: string): string => (human ? p.fg("accent", text) : text);
    return {
      key: `msg:${m.id}`,
      ref: `msg:${m.id}`,
      kind: "entry",
      icon: human ? p.fg("accent", "✎") : dim(p, "✎"),
      title: tone(title),
      // Open, the body shows the text: the title is only the short head, so the text is not shown twice.
      ...(hasBody ? { openTitle: tone(head) } : {}),
      ...(name ? { author: p.fg(color, name) } : {}),
      facet: { type: human ? "message" : m.kind === "task" ? "task" : "steer", author: human ? "human" : m.kind === "unknown" ? "unknown" : "agent" },
      meta: [dim(p, clock.time(m.ts)), ...(name ? [dim(p, name)] : [])].join(dim(p, " · ")),
      ...(hasBody ? { body: { markdown: m.text } } : {}),
    };
  };

  const telemetryNode = (item: TelemetryItem): Node => ({
    key: item.key,
    ref: item.key,
    kind: "entry",
    icon: dim(p, item.kind === "assistant" ? "◇" : "▫"),
    title: dim(p, item.kind === "assistant" ? `assistant: ${item.title}` : item.title),
    ...(item.body !== undefined && (item.body.includes("\n") || item.body.length > 100) ? { body: { markdown: item.body } } : {}),
  });

  /** The telemetry under an event, rows of its own session first; another session's rows (a child) are under a header. */
  const telemetryRows = (groups: readonly TelemetryGroup[]): Node[] =>
    groups.flatMap((g) => {
      const rows = g.items.map(telemetryNode);
      return g.session.isRoot ? rows : [{ key: `tele-head:${g.items[0]!.key}`, kind: "info" as const, title: dim(p, `┄ ${g.session.name}`), attached: rows }];
    });

  interface Spec {
    icon: string;
    color?: ThemeColor | undefined;
    title: string;
    /** Styled, appended to the title. */
    suffix?: string | undefined;
    badge?: string | undefined;
    /** Styled badges for the meta line. */
    badges?: (string | undefined)[];
    /** Plain text, for the state filter. */
    state?: string | undefined;
    body?: Body | undefined;
    links?: Node[];
    /** `e` opens this file instead of the body. */
    edit?: Node["edit"];
  }

  /** `prompted by User: "…"`: the human message nearest before the event in its session. */
  const promptedBy = (event: BinderEvent): Node | undefined => {
    const message = model.sessions.promptedBy(event);
    return message ? link(`${event.id}:prompt`, `prompted by User: "${oneLine(message.text).slice(0, 120)}"`, { type: "message", id: message.id }, "message") : undefined;
  };

  const make = (event: BinderEvent, spec: Spec): Node => {
    const sep = dim(p, " · ");
    // Written on an abandoned `/tree` branch: dimmed, and it still counts in the state.
    const off = model.sessions.offBranch(event);
    const offBadge = off ? dim(p, "off-branch") : undefined;
    const meta = [
      dim(p, clock.time(event.ts)),
      ...[authorName(event, rootId)].filter((x): x is string => x !== undefined).map((a) => dim(p, a)),
      ...(spec.badges ?? []).filter((b): b is string => b !== undefined),
      ...(offBadge ? [offBadge] : []),
      ...[headText(event)].filter((x): x is string => x !== undefined).map((h) => dim(p, h)),
    ].join(sep);
    const attached = artifactNodes(event);
    const badge = [spec.badge, offBadge].filter((b): b is string => !!b).join(" ");
    const links = [...(spec.links ?? []), ...[promptedBy(event)].filter((x): x is Node => x !== undefined)];
    return {
      key: event.id,
      ref: `event:${event.id}`,
      kind: "entry",
      icon: off ? dim(p, spec.icon) : spec.color ? p.fg(spec.color, spec.icon) : spec.icon,
      title: (off ? dim(p, oneLine(spec.title)) : toned(p, event, oneLine(spec.title))) + (spec.suffix ?? ""),
      ...(authorTag(p, event, rootId) ? { author: authorTag(p, event, rootId)! } : {}),
      ...(badge ? { badge } : {}),
      ...(spec.edit ? { edit: spec.edit } : {}),
      facet: { type: typeWord(event), author: event.author.kind, state: spec.state },
      meta,
      ...(spec.body ? { body: spec.body } : {}),
      ...(links.length > 0 ? { children: links } : {}),
      ...(attached.length > 0 ? { attached } : {}),
    };
  };

  const commitSuffix = (event: BinderEvent): string => {
    const commit = str(event.commit);
    return commit ? dim(p, ` · ${commit.slice(0, 7)}`) : "";
  };

  /** `text`: the version of a finding whose title and body show (the newest, in the Findings tab). `inStep`: the row is in the history of its step, which says so already. */
  const entry = (event: BinderEvent, text: BinderEvent = event, inStep = false): Node => {
    switch (event.type) {
      case "finding":
        return findingEntry(event, text);
      case "verification": {
        const view = d.byId.get(event.id);
        const state = view?.kind === "verification" ? view.state : "fail";
        const n = int(event.step);
        const icon = { pass: ["✓", "success"], fail: ["✗", "error"], blocked: ["⊘", "warning"], cancelled: ["✕", "dim"] }[state] as [string, ThemeColor];
        return make(event, {
          icon: icon[0],
          color: icon[1],
          title: `Check: ${titleOf(event) || "(untitled)"}${n !== undefined && !inStep ? ` · step ${n}` : ""}`,
          badge: stateText(state),
          badges: [stateText(state)],
          state,
          body: markdown(event.body),
          links: n !== undefined ? [stepLink(event, n)] : [],
        });
      }
      case "plan":
        return planEntry(event);
      case "update":
        return updateEntry(event);
      case "meta":
        return metaEntry(event);
      default:
        return recordEntry(event);
    }
  };

  function findingEntry(event: BinderEvent, text: BinderEvent): Node {
    const view = d.byId.get(event.id);
    const finding: FindingView | undefined = view?.kind === "finding" ? view : undefined;
    const first = !finding || finding.event === event;
    const severity = str(event.severity);
    const sev = severity !== undefined ? severityText(p, severity) : undefined;
    const state = first && finding ? stateText(finding.state) : undefined;
    const edited = first && finding?.edited ? dim(p, "edited") : undefined;
    const label = (str(event.source) ? "Comment" : "Finding") + (first ? "" : " edited");
    const links: Node[] = [];
    const file = str(event.file);
    const line = int(event.line);
    const edit = file ? { path: absolute(file), line } : undefined;
    if (file && edit) {
      links.push({ ...link(`${event.id}:file`, `${file}${line !== undefined ? `:${line}` : ""}`, { type: "file", file, line }, "file"), edit, file: { path: edit.path } });
    }
    const n = int(event.step);
    if (n !== undefined) links.push(stepLink(finding?.event ?? event, n));
    const url = str(event.url);
    if (url) links.push(link(`${event.id}:url`, url, { type: "url", url }, "link"));
    if (!first && finding) links.push(link(`${event.id}:finding`, `finding: ${titleOfItem(finding)}`, { type: "event", id: finding.id }, "finding"));
    return make(event, {
      icon: str(event.source) ? "✉" : "⚑",
      color: str(event.source) ? "accent" : (severityColor(severity) ?? "warning"),
      title: `${label}: ${titleOf(text) || "(untitled)"}`,
      badge: [sev, state, edited].filter((x) => x !== undefined).join(" ") || undefined,
      badges: [sev, state, edited],
      state: finding?.state,
      body: markdown(text.body),
      links,
      edit,
    });
  }

  function recordEntry(event: BinderEvent): Node {
    const kind = RECORDS[event.type];
    const view = d.byId.get(event.id);
    const state = view?.kind === "record" && view.state !== "active" ? stateText(view.state) : undefined;
    const links: Node[] = [];
    const n = int(event.step);
    if (n !== undefined) links.push(stepLink(event, n));
    const url = event.type === "pr" ? str(event.url) : undefined;
    if (url) links.push(link(`${event.id}:url`, url, { type: "url", url }, "link"));
    const replaces = str(event.replaces);
    const replaced = replaces !== undefined ? d.byId.get(replaces) : undefined;
    if (replaced) links.push(link(`${event.id}:replaces`, `replaces ${wordOf(replaced)}: ${titleOfItem(replaced)}`, { type: "event", id: replaced.id }, wordOf(replaced)));
    const cites = Array.isArray(event.cites) ? (event.cites as unknown[]).filter((c): c is string => typeof c === "string") : [];
    cites.forEach((cite, i) => {
      const key = `${event.id}:cite${i}`;
      if (cite.startsWith("session:")) {
        const node = sessionLink(key, cite);
        if (node) links.push(node);
        return;
      }
      const target = d.byId.get(cite);
      links.push(link(key, target ? `cites ${wordOf(target)}: ${titleOfItem(target)}` : `cites ${cite}`, { type: "event", id: target?.id ?? cite }, target ? wordOf(target) : "item"));
    });
    return make(event, {
      icon: kind?.icon ?? "·",
      color: kind?.color,
      title: `${kind?.label ?? event.type}: ${titleOf(event) || "(untitled)"}`,
      badge: state,
      badges: [state],
      state: view?.kind === "record" ? view.state : undefined,
      body: markdown(event.body),
      links,
    });
  }

  function planEntry(event: BinderEvent): Node {
    const rev = d.revisions.find((r) => r.event === event);
    if (!rev) return make(event, { icon: "▤", color: "mdHeading", title: "Plan revision" });
    const previous = d.revisions[rev.revision - 2];
    const textChanged = rev.markdown !== (previous?.markdown ?? "");
    const summary = previous
      ? rev.changes.length > 0
        ? rev.changes.slice(0, 3).map((c) => `${CHANGE_GLYPHS[c.kind]} step ${c.n}`).join(", ") + (rev.changes.length > 3 ? ", …" : "")
        : textChanged
          ? "text changed"
          : ""
      : rev.steps.length > 0
        ? `${rev.steps.length} step${rev.steps.length === 1 ? "" : "s"}`
        : "";
    const colors = { added: "success", removed: "error", reset: "warning", description: "muted" } as const;
    const lines = rev.changes.map((c) => `${p.fg(colors[c.kind], CHANGE_GLYPHS[c.kind])} ${c.n} ${c.title}`);
    if (textChanged && rev.markdown.trim() !== "") lines.push(dim(p, previous ? "plan text changed" : "plan text added"));
    const links = [link(`${event.id}:edits`, `plan edits, revision ${rev.revision}`, { type: "plan-edits", revision: rev.revision }, "plan edits")];
    if (rev.copiedFrom) {
      links.push(link(`${event.id}:copy`, `copied from binder ${rev.copiedFrom.root_session.slice(0, 8)}`, { type: "binder", rootId: rev.copiedFrom.root_session, id: rev.copiedFrom.id }, "binder"));
    }
    return make(event, {
      icon: "▤",
      color: "mdHeading",
      title: `Plan revision ${rev.revision}${summary ? ` · ${summary}` : ""}`,
      body: lines.length > 0 ? { lines } : undefined,
      links,
    });
  }

  function updateEntry(event: BinderEvent): Node {
    const action = str(event.action) ?? "update";
    const spec = ACTIONS[action];
    const note = markdown(event.note);
    const about = str(event.about);
    const n = int(event.step);
    const base = { icon: spec?.icon ?? "·", color: spec?.color ?? "muted", body: note, suffix: commitSuffix(event) };
    if (about !== undefined) {
      const item = d.byId.get(about);
      if (!item) return make(event, { ...base, title: `Update: ${action}` });
      const word = wordOf(item);
      return make(event, {
        ...base,
        title: `${spec?.verb ?? action} ${word}: ${titleOfItem(item)}`,
        links: [link(`${event.id}:about`, `${word}: ${titleOfItem(item)}`, { type: "event", id: item.id }, word)],
      });
    }
    if (n !== undefined) {
      return make(event, { ...base, title: `Step ${n} ${spec?.step ?? action}`, links: note ? [stepLink(event, n)] : [] });
    }
    return make(event, { ...base, title: `Update: ${action}` });
  }

  function metaEntry(event: BinderEvent): Node {
    const key = str(event.key) ?? "meta";
    const value = str(event.value) ?? "";
    const base = { icon: "≡", color: "dim" as const };
    switch (key) {
      case "branch":
        return make(event, { ...base, title: `Branch: ${value}` });
      case "title":
        return make(event, { ...base, title: `Title: ${value}` });
      case "pr": {
        const number = typeof event.number === "number" ? event.number : undefined;
        return make(event, { ...base, title: number !== undefined ? `PR #${number}` : `PR: ${value}`, links: [link(`${event.id}:url`, value, { type: "url", url: value }, "link")] });
      }
      case "related":
        return make(event, {
          ...base,
          title: `Related binder ${value.slice(0, 8)}`,
          links: [link(`${event.id}:binder`, `binder ${value}`, { type: "binder", rootId: value }, "binder")],
        });
      default:
        return make(event, { ...base, title: `${key}: ${value}` });
    }
  }

  const VERBS: Record<string, string> = { start: "Started", resolve: "Resolved", block: "Blocked", cancel: "Cancelled", reopen: "Reopened", reply: "Reply" };

  /** The update events of an item, oldest first: the thread of a finding, or the cancel of a check or record. */
  const threadOf = (event: BinderEvent): BinderEvent[] => {
    const view = d.byId.get(event.id);
    return view && view.event === event ? view.updates.map((u) => u.event) : [];
  };

  /** One update as a short row of a thread: `Resolved · d4e5f6a`, `Reply: the answer`. */
  const threadRow = (update: BinderEvent, parent: BinderEvent): Node => {
    const node = tabEntry(update);
    const action = str(update.action) ?? "update";
    const note = str(update.note);
    const verb = VERBS[action] ?? action;
    const commit = str(update.commit);
    const short = `${verb}${commit ? ` · ${commit.slice(0, 7)}` : ""}`;
    const color = ACTIONS[action]?.color;
    const title = action === "reply" && note ? `${verb}: ${oneLine(note)}` : short;
    return {
      ...withoutLinks(node, (t) => t.type === "event" && (t.id === parent.id || d.byId.get(t.id)?.event === parent)),
      title: toned(p, update, color ? p.fg(color, title) : title),
      openTitle: toned(p, update, color ? p.fg(color, short) : short),
      thread: true,
    };
  };

  /**
   * An event as a row outside the Timeline (Steps, Findings): its artifacts are rows inside it, and a dim `❏` marks the
   * collapsed row; its updates (the thread) are rows inside it too. `prefix` keeps keys unique within a tree.
   */
  function tabEntry(event: BinderEvent, options: { prefix?: string; text?: BinderEvent; inStep?: boolean } = {}): Node {
    const { attached, ...node } = entry(event, options.text, options.inStep);
    const artifacts = attached ?? [];
    const prefix = options.prefix ?? "";
    const thread = threadOf(event).map((u) => threadRow(u, event));
    const children = [...(node.children ?? []), ...thread, ...artifacts];
    const trail = artifactTrail(p, artifacts.length);
    const out: Node = { ...node, ...(children.length > 0 ? { children, ...(thread.length > 0 ? { tail: 8 } : {}) } : {}), ...(trail ? { trail } : {}) };
    return prefix ? rekey(out, prefix) : out;
  }

  return { entry, tabEntry, link, messageNode, telemetryRows };
}

const LINKED_FROM = { forked: "forked from this one", copied: "copied this plan", related: "related" } as const;

export function buildTimeline(env: TimelineEnv): Node[] {
  const { model, palette: p, clock } = env;
  const { entry, link, messageNode, telemetryRows } = createEntries(env);
  const nodes: Node[] = [];
  const forked = model.manifest?.forked_from;
  if (forked) {
    nodes.push({
      key: "forked_from",
      kind: "entry",
      icon: dim(p, "≡"),
      title: dim(p, `Forked from binder ${forked.slice(0, 8)}`),
      children: [link("forked_from:binder", `binder ${forked}`, { type: "binder", rootId: forked }, "binder")],
    });
  }
  // The other direction: the binders that were forked from this one, copied its plan, or name it as related.
  for (const from of model.linkedFrom) {
    nodes.push({
      key: `linked:${from.kind}:${from.rootId}`,
      kind: "entry",
      icon: dim(p, "≡"),
      title: dim(p, `Linked from binder ${from.rootId.slice(0, 8)} · ${LINKED_FROM[from.kind]}${from.branch ? ` · ${oneLine(from.branch)}` : ""}`),
      children: [link(`linked:${from.kind}:${from.rootId}:binder`, `binder ${from.rootId}`, { type: "binder", rootId: from.rootId }, "binder")],
    });
  }
  if (env.telemetry) {
    for (const s of model.sessions.missing) nodes.push({ key: `missing:${s.id}`, kind: "info", title: dim(p, `Session file missing: ${s.name}`) });
  }
  const telemetry = env.telemetry ? model.sessions.telemetry(model.events) : undefined;
  let day: string | undefined;
  const push = (ts: string, node: Node): void => {
    const dayKey = clock.day(ts);
    if (dayKey !== day) {
      day = dayKey;
      nodes.push({ key: `day:${nodes.length}:${dayKey}`, kind: "day", selectable: false, title: dim(p, `── ${clock.dayLabel(ts)} ──`) });
    }
    nodes.push(node);
  };
  // Order: events keep file order; a user message goes before the first event that is not older than it.
  const messages = model.sessions.messages;
  let next = 0;
  const flush = (until: number): void => {
    while (next < messages.length && messages[next]!.time <= until) {
      const m = messages[next++]!;
      const node = messageNode(m);
      const groups = telemetry?.get(m);
      push(m.ts, groups ? { ...node, attached: [...(node.attached ?? []), ...telemetryRows(groups)] } : node);
    }
  };
  for (const event of model.events) {
    if (event.type === "meta" && event.key === "session") continue;
    flush(Date.parse(event.ts));
    const node = entry(event);
    const groups = telemetry?.get(event);
    push(event.ts, groups ? { ...node, attached: [...(node.attached ?? []), ...telemetryRows(groups)] } : node);
  }
  flush(Number.POSITIVE_INFINITY);
  return nodes;
}
