import { closeSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BinderEvent, Manifest } from "./store.ts";
import { defaultWriterName } from "./store.ts";
import { childFolderOf, listSessionFiles, readSessionHeader } from "./sessions.ts";

/**
 * The session files of a binder, read for the viewer: user messages, the active path of each session (to place events
 * and spot the ones on an abandoned `/tree` branch), and telemetry (assistant messages and tool calls).
 * Pi's session format: one JSON line per entry, `id` / `parentId` make a tree, the leaf is the last entry written.
 */

// ---------------------------------------------------------------------------------------------------------------------
// One session file

export interface ToolCall {
  name: string;
  /** The argument that says what the call did (`command`, `path`, ...), else the arguments as JSON; cut short. */
  arg: string;
}

/** What the viewer keeps of an entry: ids, time, and the text of user and assistant messages. */
export interface SessionEntry {
  id: string;
  parentId: string | null;
  ts: string;
  role?: "user" | "assistant";
  /** A user message: its text. An assistant message: its text blocks (cut at `MAX_TEXT`). */
  text?: string;
  calls?: ToolCall[];
}

export interface SessionFile {
  /** In file order. */
  entries: SessionEntry[];
  byId: Map<string, SessionEntry>;
  /** The texts that this session asked a subagent to do with `subagent({action: "steer", message})`, trimmed. */
  steers: Set<string>;
  /** The latest `session_info` name, as Pi shows it; what a child's events are recorded under. */
  name: string | undefined;
}

const MAX_TEXT = 4000;
const MAX_ARG = 300;
const ARG_KEYS = ["command", "path", "file_path", "pattern", "query", "url", "task", "message", "id"];

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b): b is { type: "text"; text: string } => typeof b === "object" && b !== null && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string")
    .map((b) => b.text)
    .join("\n");
};

function argOf(args: unknown): string {
  if (typeof args !== "object" || args === null) return "";
  const record = args as Record<string, unknown>;
  for (const key of ARG_KEYS) if (typeof record[key] === "string") return (record[key] as string).replace(/\s+/g, " ").trim().slice(0, MAX_ARG);
  const json = JSON.stringify(args);
  return json === "{}" ? "" : json.slice(0, MAX_ARG);
}

/** Adds one line to a file. Header, lines that don't parse and entries without an id are skipped. */
function addLine(file: SessionFile, line: string): void {
  let o: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
    o = parsed as Record<string, unknown>;
  } catch {
    return;
  }
  if (o.type === "session_info" && typeof o.name === "string") file.name = o.name.trim() || undefined;
  if (o.type === "session" || typeof o.id !== "string") return;
  const entry: SessionEntry = { id: o.id, parentId: typeof o.parentId === "string" ? o.parentId : null, ts: typeof o.timestamp === "string" ? o.timestamp : "" };
  const message = o.type === "message" && typeof o.message === "object" && o.message !== null ? (o.message as Record<string, unknown>) : undefined;
  if (message?.role === "user") {
    entry.role = "user";
    entry.text = textOf(message.content);
  } else if (message?.role === "assistant") {
    entry.role = "assistant";
    entry.text = textOf(message.content).slice(0, MAX_TEXT);
    const calls: ToolCall[] = [];
    for (const block of Array.isArray(message.content) ? (message.content as Record<string, unknown>[]) : []) {
      if (block?.type !== "toolCall" || typeof block.name !== "string") continue;
      calls.push({ name: block.name, arg: argOf(block.arguments) });
      const args = block.arguments as Record<string, unknown> | undefined;
      if (block.name === "subagent" && args?.action === "steer" && typeof args.message === "string") file.steers.add(args.message.trim());
    }
    if (calls.length > 0) entry.calls = calls;
  }
  file.entries.push(entry);
  file.byId.set(entry.id, entry);
}

interface Cached {
  mtimeMs: number;
  size: number;
  /** Bytes read so far, up to the end of the last complete line: the file only grows, so a change reads from here. */
  offset: number;
  /** The last bytes before `offset`: a file that was rewritten in place no longer has them there. */
  tail: Buffer;
  file: SessionFile;
}

const cache = new Map<string, Cached>();
/** The session files that stay in memory: the ones read most recently (enough for the sessions of a few binders). */
const MAX_CACHED_FILES = 200;
/** Files that could not be read, by the stamp they had: not tried again until the file changes. */
const failed = new Map<string, string>();

const CHUNK = 8 * 1024 * 1024;
const TAIL = 64;

const stampOf = (stat: { mtimeMs: number; size: number }): string => `${stat.mtimeMs}:${stat.size}`;

/** The stamp that tells whether a file changed: `mtime:size`, or `missing`. */
export function fileStamp(path: string | undefined): string {
  if (path === undefined) return "missing";
  try {
    return stampOf(statSync(path));
  } catch {
    return "missing";
  }
}

const newFile = (): Cached => ({ mtimeMs: 0, size: 0, offset: 0, tail: Buffer.alloc(0), file: { entries: [], byId: new Map(), steers: new Set(), name: undefined } });

function readFully(fd: number, length: number, position: number): Buffer {
  const buf = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const n = readSync(fd, buf, read, length - read, position + read);
    if (n === 0) break;
    read += n;
  }
  return buf.subarray(0, read);
}

/**
 * A session file and the stamp it was read at, cached by modification time and size; a file that grew is read from where
 * the last read stopped, in chunks. Data is undefined when the file does not exist or cannot be read.
 */
export function readSessionStamped(path: string): { data: SessionFile | undefined; stamp: string } {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    cache.delete(path);
    failed.delete(path);
    return { data: undefined, stamp: "missing" };
  }
  const stamp = stampOf(stat);
  let hit = cache.get(path);
  if (hit) {
    // Set again, so the Map's order is least recently read first.
    cache.delete(path);
    cache.set(path, hit);
  }
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return { data: hit.file, stamp };
  if (failed.get(path) === stamp) return { data: undefined, stamp };
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    // Read again from the start when the file got shorter, or no longer has what was read last (it was rewritten).
    if (hit && (stat.size < hit.offset || !readFully(fd, hit.tail.length, hit.offset - hit.tail.length).equals(hit.tail))) hit = undefined;
    const fresh = hit ?? newFile();
    let carry: Buffer[] = [];
    let consumed = fresh.offset;
    for (let pos = fresh.offset; pos < stat.size; ) {
      const buf = readFully(fd, Math.min(CHUNK, stat.size - pos), pos);
      if (buf.length === 0) break;
      let from = 0;
      for (let nl = buf.indexOf(0x0a); nl >= 0; nl = buf.indexOf(0x0a, from)) {
        const line = carry.length > 0 ? Buffer.concat([...carry, buf.subarray(from, nl)]) : buf.subarray(from, nl);
        carry = [];
        if (line.length > 0) addLine(fresh.file, line.toString("utf8"));
        from = nl + 1;
        consumed = pos + from;
      }
      if (from < buf.length) carry.push(Buffer.from(buf.subarray(from)));
      pos += buf.length;
    }
    fresh.offset = consumed;
    fresh.tail = readFully(fd, Math.min(TAIL, consumed), consumed - Math.min(TAIL, consumed));
    fresh.mtimeMs = stat.mtimeMs;
    fresh.size = stat.size;
    cache.set(path, fresh);
    if (cache.size > MAX_CACHED_FILES) cache.delete(cache.keys().next().value!);
    failed.delete(path);
    return { data: fresh.file, stamp };
  } catch {
    cache.delete(path);
    failed.set(path, stamp);
    return { data: undefined, stamp };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** A session file, cached: see `readSessionStamped`. */
export const readSessionFile = (path: string): SessionFile | undefined => readSessionStamped(path).data;

const dirs = new Map<string, { mtimeMs: number; subdirs: string[] }>();

/**
 * The stamp of a folder tree: the modification times of the folders in it. Creating a file or folder changes the stamp of
 * the folder it is in, so a new child session (`<runId>/run-0/session.jsonl`) shows. A folder is listed again only when
 * its own time changed, so a poll is one `stat` per folder.
 */
export function folderTreeStamp(dir: string | undefined): string {
  if (dir === undefined) return "";
  let mtimeMs;
  try {
    mtimeMs = statSync(dir).mtimeMs;
  } catch {
    dirs.delete(dir);
    return "missing";
  }
  let known = dirs.get(dir);
  if (!known || known.mtimeMs !== mtimeMs) {
    let subdirs: string[] = [];
    try {
      subdirs = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(dir, e.name));
    } catch {
      // Listed again at the next change.
    }
    known = { mtimeMs, subdirs };
    dirs.set(dir, known);
  }
  return `${mtimeMs}(${known.subdirs.map(folderTreeStamp).join(",")})`;
}

/** The entries from the root to the leaf (the last entry written), following `parentId`. */
export function activePath(file: SessionFile): SessionEntry[] {
  const out: SessionEntry[] = [];
  const seen = new Set<string>();
  for (let e = file.entries.at(-1); e && !seen.has(e.id); e = e.parentId !== null ? file.byId.get(e.parentId) : undefined) {
    seen.add(e.id);
    out.push(e);
  }
  return out.reverse();
}

// ---------------------------------------------------------------------------------------------------------------------
// The sessions of a binder

export interface BinderSession {
  id: string;
  /** From the `session` meta event, or found in the root's child folder. */
  file: string | undefined;
  /** The session's name in Pi, else `main` for the root, `subagent:<short-id>` for a child (what its events are recorded under). */
  name: string;
  isRoot: boolean;
  parentFile: string | undefined;
  /** Undefined: the file is missing. */
  data: SessionFile | undefined;
  /** The active path, root first. */
  path: SessionEntry[];
  /** Entry id to its position on the active path. */
  onPath: Map<string, number>;
  /** ISO time the session started, for ordering. */
  start: string;
  stamp: string;
}

export type MessageKind =
  /** A message in the root session: from the user. */
  | "user"
  /** The first message of a child: the task its parent gave it. */
  | "task"
  /** A later message of a child that the parent's `subagent` steer call also has. */
  | "steer"
  /** A later message of a child with no such call: the sender is unknown. */
  | "unknown";

export interface UserMessage {
  /** The entry id. Unique in a binder in practice: copies of an entry (same id and time) are dropped. */
  id: string;
  session: BinderSession;
  kind: MessageKind;
  text: string;
  ts: string;
  /** Epoch milliseconds of `ts`, `Infinity` when it does not parse. */
  time: number;
  /** For `task` and `steer`: the session that sent it. */
  sender: BinderSession | undefined;
}

/** One line of telemetry: a tool call, or the text of an assistant message. */
export interface TelemetryItem {
  /** Unique in the binder. */
  key: string;
  session: BinderSession;
  entry: string;
  kind: "assistant" | "tool";
  title: string;
  /** The whole text of an assistant message. */
  body: string | undefined;
}

/** A Timeline row that telemetry hangs under: a binder event or a user message. */
export type TelemetryAnchor = BinderEvent | UserMessage;

export interface TelemetryGroup {
  session: BinderSession;
  items: TelemetryItem[];
}

const parseTime = (ts: string): number => {
  const t = Date.parse(ts);
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
};

const byNumber = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);

/** An entry is a copy of another when both its id and its time match: ids are short and only unique within a session. */
const copyKey = (e: SessionEntry): string => `${e.id}@${e.ts}`;

/**
 * pi-subagents wraps the text of a steer or follow-up it delivers to a running child (`formatSteerMessage`). The text the
 * parent sent is inside; a message that is not wrapped stays as it is.
 */
const STEER_WRAPPER = /^(?:Mid-run steering|Queued follow-up) from the parent orchestrator:\n\n([\s\S]*?)\n\nIncorporate this guidance/;
const unwrapSteer = (text: string): string => STEER_WRAPPER.exec(text)?.[1]?.trim() || text;

const isHidden = (e: BinderEvent): boolean => e.type === "meta" && e.key === "session";

export const telemetryRef = (session: string, entry: string): string => `tele:${session}#${entry}`;

export class SessionIndex {
  /** Root first, then the children by start time. */
  readonly sessions: BinderSession[];
  readonly byId = new Map<string, BinderSession>();
  /** User messages in time order (file order within a session breaks ties). */
  readonly messages: UserMessage[] = [];
  readonly messageById = new Map<string, UserMessage>();
  /** Per session: the entries that are copies of another session's (a fork, a fork-context child). */
  private readonly copies = new Map<string, Set<string>>();
  private readonly prompts = new Map<string, UserMessage | null>();
  private readonly telemetryMemo = new WeakMap<readonly BinderEvent[], Map<TelemetryAnchor, TelemetryGroup[]>>();
  private readonly placedMemo = new WeakMap<readonly BinderEvent[], Set<string>>();

  constructor(
    sessions: BinderSession[],
    /** The stamp of the root's child folder tree when the index was built. */
    private readonly folderStamp = "",
    private readonly folder: string | undefined = undefined,
  ) {
    this.sessions = sessions;
    for (const s of sessions) this.byId.set(s.id, s);
    this.collectMessages();
  }

  /** The sessions whose file is missing. */
  get missing(): BinderSession[] {
    return this.sessions.filter((s) => s.data === undefined);
  }

  /** Whether a session file was written, created or removed, or a child folder gained a run, since the index was built. */
  changed(): boolean {
    return folderTreeStamp(this.folder) !== this.folderStamp || this.sessions.some((s) => fileStamp(s.file) !== s.stamp);
  }

  private parentOf(session: BinderSession): BinderSession | undefined {
    if (session.parentFile === undefined) return undefined;
    const file = resolve(session.parentFile);
    return this.sessions.find((s) => s.file !== undefined && resolve(s.file) === file) ?? this.byId.get(readSessionHeader(session.parentFile)?.id ?? "");
  }

  private collectMessages(): void {
    // Entries that an earlier session has (or the session's parent file has) are copies: a fork or a fork-context child.
    const seen = new Set<string>();
    for (const s of this.sessions) {
      if (!s.data) continue;
      const parentData = s.parentFile !== undefined ? readSessionFile(s.parentFile) : undefined;
      const parent = s.isRoot ? undefined : this.parentOf(s);
      const copied = new Set(s.data.entries.filter((e) => seen.has(copyKey(e)) || parentData?.byId.get(e.id)?.ts === e.ts).map((e) => e.id));
      this.copies.set(s.id, copied);
      let sentTask = false;
      for (const e of s.path) {
        if (e.role !== "user" || e.text === undefined || e.text.trim() === "" || copied.has(e.id)) continue;
        const text = s.isRoot ? e.text.trim() : unwrapSteer(e.text.trim());
        let kind: MessageKind = "user";
        if (!s.isRoot) kind = !sentTask ? "task" : parent?.data?.steers.has(text) ? "steer" : "unknown";
        if (!s.isRoot) sentTask = true;
        const message: UserMessage = { id: e.id, session: s, kind, text, ts: e.ts, time: parseTime(e.ts), sender: kind === "task" || kind === "steer" ? parent : undefined };
        this.messages.push(message);
        this.messageById.set(e.id, message);
      }
      for (const e of s.data.entries) seen.add(copyKey(e));
    }
    this.messages.sort((a, b) => byNumber(a.time, b.time));
  }

  /** The user message that an event answers: the nearest one before its `entry` in the writing session, when it is human. */
  promptedBy(event: BinderEvent): UserMessage | undefined {
    const data = this.byId.get(event.session)?.data;
    if (!data || typeof event.entry !== "string") return undefined;
    const key = `${event.session}#${event.entry}`;
    let found = this.prompts.get(key);
    if (found === undefined) {
      found = null;
      const seen = new Set<string>();
      for (let e = data.byId.get(event.entry); e && !seen.has(e.id); e = e.parentId !== null ? data.byId.get(e.parentId) : undefined) {
        seen.add(e.id);
        if (e.role !== "user") continue;
        const message = this.messageById.get(e.id);
        if (message?.kind === "user" && message.session.id === event.session) found = message;
        break;
      }
      this.prompts.set(key, found);
    }
    return found ?? undefined;
  }

  /** An event whose `entry` is in its session file but not on the active path: written on an abandoned `/tree` branch. */
  offBranch(event: BinderEvent): boolean {
    const session = this.byId.get(event.session);
    if (!session?.data || typeof event.entry !== "string") return false;
    return session.data.byId.has(event.entry) && !session.onPath.has(event.entry);
  }

  /** The keys of the telemetry items that `telemetry(events)` places: the ones the Timeline can show. */
  placed(events: readonly BinderEvent[]): Set<string> {
    let keys = this.placedMemo.get(events);
    if (!keys) {
      keys = new Set([...this.telemetry(events).values()].flatMap((groups) => groups.flatMap((g) => g.items.map((i) => i.key))));
      this.placedMemo.set(events, keys);
    }
    return keys;
  }

  /**
   * The telemetry of the sessions, by the Timeline row it hangs under: an event or a user message. An item of a session
   * goes under the latest event or user message of the same session that is before it on the active path, so it never
   * lands above a later message; failing that, under the latest event of any session that is not newer than the item.
   * Calls to the binder tools are left out.
   */
  telemetry(events: readonly BinderEvent[]): Map<TelemetryAnchor, TelemetryGroup[]> {
    const memo = this.telemetryMemo.get(events);
    if (memo) return memo;
    const shown = events.filter((e) => !isHidden(e));
    const byTime = shown.map((event, order) => ({ event, time: parseTime(event.ts), order })).filter((a) => a.time !== Number.POSITIVE_INFINITY).sort((a, b) => byNumber(a.time, b.time) || a.order - b.order);
    const out = new Map<TelemetryAnchor, Map<string, TelemetryItem[]>>();
    const add = (event: TelemetryAnchor, item: TelemetryItem): void => {
      const groups = out.get(event) ?? new Map<string, TelemetryItem[]>();
      out.set(event, groups);
      const items = groups.get(item.session.id) ?? [];
      groups.set(item.session.id, items);
      items.push(item);
    };
    for (const s of this.sessions) {
      if (!s.data) continue;
      const own: { event: TelemetryAnchor; order: number; pos: number }[] = shown
        .map((event, order) => ({ event, order, pos: typeof event.entry === "string" && event.session === s.id ? s.onPath.get(event.entry) : undefined }))
        .filter((a): a is { event: BinderEvent; order: number; pos: number } => a.pos !== undefined);
      // The user messages of the session are anchors too; at the same position the event comes later and wins.
      s.path.forEach((entry, pos) => {
        const message = this.messageById.get(entry.id);
        if (message && message.session.id === s.id) own.push({ event: message, order: -1, pos });
      });
      own.sort((a, b) => a.pos - b.pos || a.order - b.order);
      let j = -1;
      s.path.forEach((entry, pos) => {
        if (entry.role !== "assistant" || this.copies.get(s.id)?.has(entry.id)) return;
        const items = telemetryItems(s, entry);
        if (items.length === 0) return;
        while (j + 1 < own.length && own[j + 1]!.pos < pos) j++;
        let anchor: TelemetryAnchor | undefined = j >= 0 ? own[j]!.event : undefined;
        if (!anchor) {
          const time = parseTime(entry.ts);
          let lo = 0;
          let hi = byTime.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (byTime[mid]!.time <= time) lo = mid + 1;
            else hi = mid;
          }
          anchor = lo > 0 ? byTime[lo - 1]!.event : undefined;
        }
        if (anchor) for (const item of items) add(anchor, item);
      });
    }
    const result = new Map<TelemetryAnchor, TelemetryGroup[]>();
    for (const [event, groups] of out) result.set(event, this.sessions.filter((s) => groups.has(s.id)).map((session) => ({ session, items: groups.get(session.id)! })));
    this.telemetryMemo.set(events, result);
    return result;
  }
}

/** The lines an assistant message makes: its text, then each tool call. */
export function telemetryItems(session: BinderSession, entry: SessionEntry): TelemetryItem[] {
  const items: TelemetryItem[] = [];
  const text = (entry.text ?? "").trim();
  const make = (n: number, kind: TelemetryItem["kind"], title: string, body?: string): void => {
    items.push({ key: telemetryRef(session.id, entry.id) + (n > 0 ? `:${n}` : ""), session, entry: entry.id, kind, title, body });
  };
  if (text !== "") make(0, "assistant", text.replace(/\s+/g, " "), text);
  for (const call of entry.calls ?? []) {
    // The binder's own calls are the events themselves.
    if (call.name.startsWith("binder_")) continue;
    make(items.length, "tool", `${call.name}${call.arg ? ` ${call.arg}` : ""}`);
  }
  return items;
}

export interface IndexInput {
  rootId: string;
  manifest: Manifest | undefined;
  events: readonly BinderEvent[];
}

/**
 * The sessions of a binder: the ones `meta session` events name, plus the files in the root's child folder (a child
 * that never wrote). Files are read here; a missing file is a session without data.
 */
export function buildSessionIndex({ rootId, manifest, events }: IndexInput): SessionIndex {
  const known = new Map<string, { id: string; file: string | undefined; parentFile: string | undefined }>();
  const rootMeta = events.find((e) => e.type === "meta" && e.key === "session" && e.session === rootId);
  const rootFile = manifest?.root_session_file ?? (typeof rootMeta?.value === "string" ? rootMeta.value : undefined);
  known.set(rootId, { id: rootId, file: rootFile, parentFile: undefined });
  for (const e of events) {
    if (!(e.type === "meta" && e.key === "session") || known.has(e.session)) continue;
    known.set(e.session, { id: e.session, file: typeof e.value === "string" && e.value !== "" ? e.value : undefined, parentFile: typeof e.parent === "string" ? e.parent : undefined });
  }
  // A session that wrote without a `session` event still has a name.
  for (const e of events) if (!known.has(e.session)) known.set(e.session, { id: e.session, file: undefined, parentFile: undefined });
  // Before the files are listed: a folder that changes after this is noticed by the next `changed()`.
  const folder = rootFile !== undefined ? childFolderOf(rootFile) : undefined;
  const folderStamp = folderTreeStamp(folder);
  if (rootFile !== undefined) {
    for (const file of listSessionFiles(folder!).sort()) {
      const header = readSessionHeader(file);
      if (!header || known.has(header.id)) continue;
      known.set(header.id, { id: header.id, file, parentFile: header.parentSession });
    }
  }
  const sessions: BinderSession[] = [];
  for (const { id, file, parentFile } of known.values()) {
    const { data, stamp } = file !== undefined ? readSessionStamped(file) : { data: undefined, stamp: "missing" };
    const header = data && file !== undefined ? readSessionHeader(file) : undefined;
    const path = data ? activePath(data) : [];
    sessions.push({
      id,
      file,
      name: data?.name ?? defaultWriterName({ sessionId: id, isChild: id !== rootId }),
      isRoot: id === rootId,
      parentFile: header?.parentSession ?? parentFile,
      data,
      path,
      onPath: new Map(path.map((e, i) => [e.id, i])),
      start: header?.timestamp ?? data?.entries[0]?.ts ?? "",
      stamp,
    });
  }
  sessions.sort((a, b) => Number(b.isRoot) - Number(a.isRoot) || byNumber(parseTime(a.start), parseTime(b.start)) || a.id.localeCompare(b.id));
  return new SessionIndex(sessions, folderStamp, folder);
}
