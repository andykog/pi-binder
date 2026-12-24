import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { isInside, noBinderMessage, readSessionHeader } from "./sessions.ts";
import type { SessionBinder } from "./sessions.ts";

/** An error whose message is meant to be shown to the agent as is. */
export class BinderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BinderError";
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Ids

export type IdKind = "plan" | "finding" | "verification" | "record" | "update" | "meta";

export const ID_PREFIX: Record<IdKind, string> = {
  plan: "pln_",
  finding: "fnd_",
  verification: "ver_",
  record: "rec_",
  update: "upd_",
  meta: "met_",
};

/** The id kind an event `type` gets. */
const TYPE_KIND: Record<string, IdKind> = {
  plan: "plan",
  finding: "finding",
  verification: "verification",
  requirement: "record",
  decision: "record",
  note: "record",
  deviation: "record",
  pr: "record",
  update: "update",
  meta: "meta",
};

export function kindOfType(type: string): IdKind | undefined {
  return Object.hasOwn(TYPE_KIND, type) ? TYPE_KIND[type] : undefined;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A ULID: 10 characters of millisecond time, 16 random ones. */
export function ulid(now: number = Date.now()): string {
  let time = "";
  for (let t = now, i = 0; i < 10; i++, t = Math.floor(t / 32)) time = CROCKFORD[t % 32]! + time;
  const bytes = randomBytes(10);
  let bits = 0;
  let acc = 0;
  let random = "";
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      random += CROCKFORD[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  return time + random;
}

export function newId(kind: IdKind, now?: number): string {
  return ID_PREFIX[kind] + ulid(now);
}

/** The kind an id belongs to, from its prefix; undefined for anything else. */
export function idKind(id: string): IdKind | undefined {
  for (const kind of Object.keys(ID_PREFIX) as IdKind[]) {
    if (id.startsWith(ID_PREFIX[kind])) return kind;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// Types

export interface Author {
  kind: "human" | "agent" | "bot";
  name?: string;
}

export interface ArtifactInput {
  path: string;
  caption?: string;
}

/** As stored in an event. `path` is relative to the binder folder (`artifacts/<sha256-12>-<basename>`). */
export interface StoredArtifact {
  path: string;
  caption?: string;
  size: number;
}

export interface BinderEvent {
  id: string;
  type: string;
  ts: string;
  /** Writing session id. */
  session: string;
  /** The session's leaf entry id at write time. */
  entry?: string;
  head?: string;
  dirty?: true;
  recorded_by: { name: string; model: string | null };
  author: Author;
  artifacts?: StoredArtifact[];
  [key: string]: unknown;
}

/** What a caller passes: the tool input plus `type`. The store adds everything else. */
export interface NewEvent {
  type: string;
  author?: Author;
  artifacts?: ArtifactInput[];
  [key: string]: unknown;
}

export interface Manifest {
  schema: 1;
  root_session_id: string;
  /** Missing for Pi. */
  host?: "opencode";
  /** Only for Pi: OpenCode keeps its sessions in a database. */
  root_session_file?: string;
  cwd: string;
  repo_name: string;
  repo_remote: string | null;
  started_at: string;
  forked_from: string | null;
}

export interface ArtifactMove {
  /** The path as the caller gave it. */
  from: string;
  /** Absolute path in the binder folder. */
  to: string;
  mode: "move" | "copy";
}

export interface AppendResult {
  event: BinderEvent;
  moves: ArtifactMove[];
}

/** The line a tool prints for an artifact. */
export function describeArtifactMove(move: ArtifactMove): string {
  return `${move.from} ${move.mode === "move" ? "moved" : "copied"} to ${move.to} (binder record: read it, keep it unchanged)`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Git

export interface GitProbe {
  /** HEAD sha and branch name (`undefined` when detached). Both undefined outside a repo. */
  headAndBranch(cwd: string): { head?: string; branch?: string; detached?: boolean };
  /** True when the working tree has changes, untracked files included. `undefined` when unknown or too slow. */
  dirty(cwd: string, timeoutMs: number): boolean | undefined;
  /** Remote URL (origin, else the first remote) and the repo's top folder. Used once, for the manifest. */
  repoInfo(cwd: string): { remote: string | null; toplevel: string | null };
  isTracked(file: string): boolean;
}

function git(cwd: string, args: string[], timeoutMs = 5000): { ok: boolean; out: string } {
  const run = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  return { ok: run.status === 0 && !run.error, out: typeof run.stdout === "string" ? run.stdout : "" };
}

export const realGit: GitProbe = {
  headAndBranch(cwd) {
    // One call for both: the first line is the sha, the second the branch name (`HEAD` when detached).
    const { ok, out } = git(cwd, ["rev-parse", "HEAD", "--abbrev-ref", "HEAD"]);
    const [head, branch] = out.split("\n");
    if (!ok || !head || !/^[0-9a-f]{40,64}$/.test(head)) return {};
    if (!branch || branch === "HEAD") return { head, detached: true };
    return { head, branch };
  },
  dirty(cwd, timeoutMs) {
    const { ok, out } = git(cwd, ["status", "--porcelain"], timeoutMs);
    return ok ? out.trim() !== "" : undefined;
  },
  repoInfo(cwd) {
    const top = git(cwd, ["rev-parse", "--show-toplevel"]);
    if (!top.ok) return { remote: null, toplevel: null };
    let remote = git(cwd, ["config", "--get", "remote.origin.url"]).out.trim();
    if (remote === "") {
      const first = git(cwd, ["remote"]).out.split("\n")[0]?.trim();
      if (first) remote = git(cwd, ["config", "--get", `remote.${first}.url`]).out.trim();
    }
    return { remote: remote === "" ? null : remote, toplevel: top.out.trim() || null };
  },
  isTracked(file) {
    return git(dirname(file), ["ls-files", "--error-unmatch", "--", file]).ok;
  },
};

function repoNameFrom(remote: string | null, fallbackDir: string): string {
  if (remote) {
    const name = remote.replace(/[/\\]+$/, "").replace(/\.git$/, "").split(/[/:\\]/).pop();
    if (name) return name;
  }
  return basename(fallbackDir);
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading

export const MAX_EVENT_BYTES = 1024 * 1024;

export function binderDir(storageDir: string, rootSessionId: string): string {
  return join(storageDir, rootSessionId);
}

/** Where `x` in the binder list moves binders when the OS trash does not work. Not a binder: the list skips it. */
export const TRASH_DIR = ".trash";

/** Moves a binder folder to `<storageDir>/.trash/<rootId>` (`<rootId>-<time>` when that is taken). Returns the new path. */
export function trashBinder(storageDir: string, rootId: string): string {
  const trash = join(storageDir, TRASH_DIR);
  mkdirSync(trash, { recursive: true, mode: 0o700 });
  let target = join(trash, rootId);
  if (existsSync(target)) target = `${target}-${Date.now()}`;
  renameSync(binderDir(storageDir, rootId), target);
  return target;
}

/** Deletes a binder folder for good. */
export function deleteBinder(storageDir: string, rootId: string): void {
  rmSync(binderDir(storageDir, rootId), { recursive: true, force: true });
}

/** Parses events.jsonl text; lines that don't parse or lack a string id and type are skipped. */
export function parseEvents(text: string): BinderEvent[] {
  const events: BinderEvent[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
      const e = parsed as Record<string, unknown>;
      if (typeof e.id === "string" && typeof e.type === "string") events.push(e as BinderEvent);
    } catch {
      // not a complete line: skipped
    }
  }
  return events;
}

const eventsCache = new Map<string, { mtimeMs: number; size: number; events: readonly BinderEvent[] }>();
/** The binders whose events stay in memory: the ones read most recently. */
const MAX_CACHED_BINDERS = 20;

/**
 * All events of a binder folder in file order. Lines that don't parse (a partial last line, garbage) are skipped.
 * Cached by modification time and size, for the most recently read binders.
 */
export function readEvents(dir: string): readonly BinderEvent[] {
  const file = join(dir, "events.jsonl");
  let stat;
  try {
    stat = statSync(file);
  } catch {
    return [];
  }
  const hit = eventsCache.get(file);
  // Deleted and set again, so the Map's order is least recently read first.
  eventsCache.delete(file);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
    eventsCache.set(file, hit);
    return hit.events;
  }
  const events = parseEvents(readFileSync(file, "utf8"));
  eventsCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, events });
  if (eventsCache.size > MAX_CACHED_BINDERS) eventsCache.delete(eventsCache.keys().next().value!);
  return events;
}

export function readManifest(dir: string): Manifest | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest;
  } catch {
    return undefined;
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// ---------------------------------------------------------------------------------------------------------------------
// The binder

export interface WriterState {
  /** The Pi session name, if set. */
  name?: string | undefined;
  model?: string | undefined;
  /** The session's current leaf entry id (`ctx.sessionManager.getLeafId()`). */
  entry?: string | undefined;
}

export interface BinderOptions {
  storageDir: string;
  /** The writing session's cwd: where git is asked, and what relative artifact paths are relative to. */
  cwd: string;
  /** Default `"move"`. */
  artifacts?: "move" | "copy";
  /** Read on every write, so the name, model and leaf are current. */
  writer?: () => WriterState;
  git?: GitProbe;
  /** Default 300. */
  dirtyTimeoutMs?: number;
  now?: () => Date;
  /** For tests: replaces `fs.renameSync` (to simulate EXDEV). */
  rename?: (from: string, to: string) => void;
}

export interface Binder {
  readonly dir: string;
  readonly rootId: string;
  /** True once the first write has created the manifest. */
  exists(): boolean;
  manifest(): Manifest | undefined;
  events(): readonly BinderEvent[];
  append(event: NewEvent): AppendResult;
  /** All or none: every event is checked before the first is written. */
  appendMany(events: NewEvent[]): AppendResult[];
  /** Absolute path of a stored artifact. */
  artifactPath(artifact: Pick<StoredArtifact, "path">): string;
}

/** The name a session writes under when it has no Pi session name: `main` for a root, `subagent:<short-id>` for a child. */
export function defaultWriterName(session: { sessionId: string; isChild: boolean }): string {
  return session.isChild ? `subagent:${session.sessionId.replace(/-/g, "").slice(-4)}` : "main";
}

function normalizeAuthor(author: Author | undefined, writerName: string): Author {
  if (!author) return { kind: "agent", name: writerName };
  const name = author.name?.trim();
  if (author.kind === "human") return { kind: "human", name: name || "User" };
  return name ? { kind: author.kind, name } : { kind: author.kind };
}

interface PreparedArtifact {
  given: string;
  from: string;
  to: string;
  stored: StoredArtifact;
  /** Already in the binder's artifacts folder: nothing to place. */
  inPlace?: true;
}

/** The binder of a session. Throws `BinderError` when the session has none (`--no-session`). Nothing is created until the first write. */
export function openBinder(session: SessionBinder, options: BinderOptions): Binder {
  if (session.kind === "none") throw new BinderError(noBinderMessage(session.reason));
  const dir = binderDir(options.storageDir, session.rootId);
  const eventsFile = join(dir, "events.jsonl");
  const manifestFile = join(dir, "manifest.json");
  const artifactsDir = join(dir, "artifacts");
  const probe = options.git ?? realGit;
  const now = options.now ?? (() => new Date());
  const rename = options.rename ?? renameSync;
  const mode = options.artifacts ?? "move";
  const dirtyTimeoutMs = options.dirtyTimeoutMs ?? 300;

  let manifestMemo: Manifest | undefined;
  /** Remembered once read, unless the folder was removed meanwhile (the viewer can remove it): then the next write starts a new binder. */
  const manifest = (): Manifest | undefined => {
    if (manifestMemo && !existsSync(manifestFile)) manifestMemo = undefined;
    return (manifestMemo ??= readManifest(dir));
  };

  /** Creates the folder and the manifest once. A losing racer reads the winner's manifest. */
  const ensureManifest = () => {
    if (manifest()) return;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const rootHeader = session.rootFile === undefined ? undefined : readSessionHeader(session.rootFile);
    const repo = probe.repoInfo(options.cwd);
    const created: Manifest = {
      schema: 1,
      root_session_id: session.rootId,
      ...(session.opencode ? { host: "opencode" } : {}),
      ...(session.rootFile === undefined ? {} : { root_session_file: session.rootFile }),
      cwd: rootHeader?.cwd ?? session.opencode?.rootCwd ?? options.cwd,
      repo_name: repoNameFrom(repo.remote, repo.toplevel ?? options.cwd),
      repo_remote: repo.remote,
      started_at: rootHeader?.timestamp ?? session.opencode?.rootStartedAt ?? now().toISOString(),
      forked_from: session.forkedFrom,
    };
    try {
      writeFileSync(manifestFile, `${JSON.stringify(created, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      manifestMemo = created;
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    // The winner may still be writing: wait briefly for a complete file.
    for (let i = 0; i < 40; i++) {
      manifestMemo = readManifest(dir);
      if (manifestMemo) return;
      sleepSync(5);
    }
    throw new BinderError(`${manifestFile} exists but cannot be read`);
  };

  const prepareArtifacts = (inputs: ArtifactInput[] | undefined): PreparedArtifact[] => {
    const out: PreparedArtifact[] = [];
    for (const input of inputs ?? []) {
      if (typeof input?.path !== "string" || input.path === "") throw new BinderError("artifact: path is required");
      let from: string;
      let size: number;
      try {
        // The real file: the hash, the git check and the move must all see the file, not a link to it.
        from = realpathSync(resolve(options.cwd, input.path));
        const stat = statSync(from);
        if (!stat.isFile()) throw new BinderError(`artifact ${input.path} is not a file`);
        size = stat.size;
      } catch (error) {
        if (error instanceof BinderError) throw error;
        throw new BinderError(`artifact ${input.path} not found`);
      }
      const realDir = join(realOrSelf(options.storageDir), session.rootId);
      if (isInside(realDir, from)) {
        // Already in this binder (a path a tool printed): refer to it, don't place it again.
        if (!isInside(join(realDir, "artifacts"), from)) {
          throw new BinderError(`artifact ${input.path} is a binder file other than an artifact: pass a copy of it instead.`);
        }
        const stored: StoredArtifact = { path: relative(realDir, from), size };
        if (input.caption) stored.caption = input.caption;
        out.push({ given: input.path, from, to: from, stored, inPlace: true });
        continue;
      }
      if (isInside(realOrSelf(options.storageDir), from)) {
        throw new BinderError(`artifact ${input.path} is inside another binder's folder: pass a copy of it instead.`);
      }
      if (mode === "move" && probe.isTracked(from)) {
        throw new BinderError(
          `artifact ${input.path} is tracked by git, and moving it would delete it from the working tree. Pass an untracked copy instead (for example copy it to /tmp and pass that path).`,
        );
      }
      // Content hash and name: the same file is the same artifact, and an existing one is reused.
      const name = `${hashFile(from)}-${basename(from)}`;
      const stored: StoredArtifact = { path: `artifacts/${name}`, size };
      if (input.caption) stored.caption = input.caption;
      out.push({ given: input.path, from, to: join(artifactsDir, name), stored });
    }
    return out;
  };

  const placeArtifact = (artifact: PreparedArtifact): ArtifactMove => {
    const move: ArtifactMove = { from: artifact.given, to: artifact.to, mode };
    mkdirSync(artifactsDir, { recursive: true, mode: 0o700 });
    const here = existsSync(artifact.to);
    if (!existsSync(artifact.from)) {
      // The same file listed twice: the first one took it.
      if (here) return move;
      throw new BinderError(`artifact ${artifact.given} disappeared before it could be stored`);
    }
    if (here) {
      if (mode === "move") {
        const a = statSync(artifact.from);
        const b = statSync(artifact.to);
        // Same file reached through another path (hard link, case-insensitive name): keep it.
        if (a.dev === b.dev && a.ino === b.ino) return move;
        unlinkSync(artifact.from);
      }
      return move;
    }
    if (mode === "copy") {
      copyFileSync(artifact.from, artifact.to);
      return move;
    }
    try {
      rename(artifact.from, artifact.to);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      const partial = `${artifact.to}.${process.pid}.part`;
      copyFileSync(artifact.from, partial);
      renameSync(partial, artifact.to);
      unlinkSync(artifact.from);
    }
    return move;
  };

  const appendMany = (inputs: NewEvent[]): AppendResult[] => {
    if (inputs.length === 0) return [];
    const writer = options.writer?.() ?? {};
    const writerName = writer.name?.trim() || defaultWriterName(session);
    const prepared = inputs.map((input) => prepareArtifacts(input.artifacts));

    const { head, branch, detached } = probe.headAndBranch(options.cwd);
    const dirty = head ? probe.dirty(options.cwd, dirtyTimeoutMs) === true : false;
    // What the file says now, not what this instance wrote: other sessions write to the same binder.
    let sessionSeen = false;
    let lastBranch: string | undefined;
    for (const e of readEvents(dir)) {
      if (e.type !== "meta") continue;
      if (e.key === "session" && e.session === session.sessionId) sessionSeen = true;
      if (e.key === "branch" && typeof e.value === "string") lastBranch = e.value;
    }
    const currentBranch = branch ?? (detached ? "(detached)" : undefined);

    const auto: NewEvent[] = [];
    if (!sessionSeen) {
      auto.push({ type: "meta", key: "session", value: session.sessionFile, parent: session.parentFile ?? null });
    }
    if (currentBranch !== undefined && currentBranch !== lastBranch) {
      auto.push({ type: "meta", key: "branch", value: currentBranch });
    }

    const build = (input: NewEvent, artifacts: PreparedArtifact[]): BinderEvent => {
      const kind = kindOfType(input.type);
      if (!kind) throw new BinderError(`unknown event type "${input.type}"`);
      const ts = now();
      const event: BinderEvent = {
        id: newId(kind, ts.getTime()),
        type: input.type,
        ts: ts.toISOString(),
        session: session.sessionId,
        recorded_by: { name: writerName, model: writer.model ?? null },
        author: normalizeAuthor(input.author, writerName),
      };
      if (writer.entry) event.entry = writer.entry;
      if (head) event.head = head;
      if (dirty) event.dirty = true;
      for (const [key, value] of Object.entries(input)) {
        if (value === undefined || key in event || RESERVED.has(key)) continue;
        event[key] = value;
      }
      if (artifacts.length > 0) event.artifacts = artifacts.map((a) => a.stored);
      return event;
    };

    const autoEvents = auto.map((input) => build(input, []));
    const events = inputs.map((input, i) => build(input, prepared[i]!));
    const lines = [...autoEvents, ...events].map((event) => {
      const line = JSON.stringify(event);
      const bytes = Buffer.byteLength(line);
      if (bytes > MAX_EVENT_BYTES) {
        throw new BinderError(
          `event of ${Math.ceil(bytes / 1024)} KB is over the 1 MB limit for one event: attach the long text as an artifact (artifacts: [{path, caption}]) and keep the body short.`,
        );
      }
      return line;
    });

    ensureManifest();
    const results = events.map((event, i): AppendResult => ({ event, moves: prepared[i]!.filter((a) => !a.inPlace).map(placeArtifact) }));
    // One write for the whole batch, so no other writer's line lands inside it.
    // A crashed writer can leave a partial last line: start on a new line, so this batch is not lost with it.
    appendFileSync(eventsFile, `${endsWithNewline(eventsFile) ? "" : "\n"}${lines.join("\n")}\n`, { mode: 0o600 });
    return results;
  };

  return {
    dir,
    rootId: session.rootId,
    exists: () => manifest() !== undefined,
    manifest,
    events: () => readEvents(dir),
    append: (event) => appendMany([event])[0]!,
    appendMany,
    artifactPath: (artifact) => join(dir, artifact.path),
  };
}

/** Fields only the store sets. */
const RESERVED = new Set(["id", "ts", "session", "entry", "head", "dirty", "recorded_by", "author", "artifacts"]);

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function hashFile(file: string): string {
  const hash = createHash("sha256");
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(1024 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex").slice(0, 12);
}

/** True for an empty or missing file, and for one whose last byte is a newline. */
function endsWithNewline(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const size = fstatSync(fd).size;
    if (size === 0) return true;
    const buf = Buffer.alloc(1);
    readSync(fd, buf, 0, 1, size - 1);
    return buf[0] === 0x0a;
  } catch {
    return true;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
