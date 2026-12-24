import { closeSync, openSync, readSync, readdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { getAgentDir } from "./config.ts";

export interface SessionHeader {
  id: string;
  cwd?: string;
  timestamp?: string;
  parentSession?: string;
}

export interface SessionLocator {
  /** The folder that holds Pi's session files (searched at any depth). Use `sessionsDirOf` to get it from the running session. */
  sessionsDir: string;
}

/** The part of Pi's SessionManager that `sessionsDirOf` reads. */
export interface SessionDirSource {
  getSessionDir(): string;
  getSessionFile(): string | undefined;
}

/**
 * The folder to search for sessions. A session dir inside `<agentDir>/sessions` (Pi's default layout, also a subagent
 * child's `<runId>/run-0` folder) searches all of `<agentDir>/sessions`. A custom session dir (`--session-dir`,
 * `sessionDir` setting) searches the folder of the binder's root file, which is that dir for a root or a child of one.
 */
export function sessionsDirOf(sessionManager: SessionDirSource, agentDir: string = getAgentDir()): string {
  const defaultRoot = join(agentDir, "sessions");
  const dir = sessionManager.getSessionDir();
  if (isInside(defaultRoot, dir)) return defaultRoot;
  const found = resolveSession(sessionManager.getSessionFile(), { sessionsDir: dir });
  return found.kind === "binder" && found.rootFile !== undefined ? dirname(found.rootFile) : dir;
}

/** Reads the first line of a session file. Undefined when the file is missing or has no session header. */
export function readSessionHeader(file: string): SessionHeader | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const chunks: Buffer[] = [];
    const buf = Buffer.alloc(16 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      const chunk = Buffer.from(buf.subarray(0, n));
      chunks.push(chunk);
      if (chunk.includes(0x0a)) break;
    }
    const first = Buffer.concat(chunks).toString("utf8").split("\n", 1)[0] ?? "";
    const parsed = JSON.parse(first) as Record<string, unknown>;
    if (parsed.type !== "session" || typeof parsed.id !== "string" || parsed.id === "") return undefined;
    const header: SessionHeader = { id: parsed.id };
    if (typeof parsed.cwd === "string") header.cwd = parsed.cwd;
    if (typeof parsed.timestamp === "string") header.timestamp = parsed.timestamp;
    if (typeof parsed.parentSession === "string" && parsed.parentSession !== "") header.parentSession = parsed.parentSession;
    return header;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const SESSION_FILE_NAME = /^\d{4}-\d{2}-\d{2}T[\d-]+Z_(.+)\.jsonl$/;

/** Session id from a file name `<timestamp>_<id>.jsonl`. Other names (e.g. a child's `session.jsonl`) carry no id. */
export function sessionIdFromFileName(file: string): string | undefined {
  return SESSION_FILE_NAME.exec(basename(file))?.[1];
}

/** The folder where children of a session are stored: `dirname(P)/basename(P, ".jsonl")/`. */
export function childFolderOf(parentFile: string): string {
  return join(dirname(parentFile), basename(parentFile, ".jsonl"));
}

/** True when `file` is below `folder` (a folder whose name starts with `..` counts as below). */
export function isInside(folder: string, file: string): boolean {
  const rel = relative(resolve(folder), resolve(file));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** All `.jsonl` files under a folder, at any depth. */
export function listSessionFiles(dir: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) listSessionFiles(path, out);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) out.push(path);
  }
  return out;
}

export type FindSessionResult =
  | { ok: true; id: string; file: string }
  | { ok: false; error: "not-found"; query: string }
  | { ok: false; error: "ambiguous"; query: string; matches: string[] };

/** Finds a session file by full id or unique id prefix under the sessions folder, child folders included. */
export function findSessionFile(query: string, locator: SessionLocator): FindSessionResult {
  const q = query.trim();
  if (q === "") return { ok: false, error: "not-found", query };
  const byId = new Map<string, string[]>();
  for (const file of listSessionFiles(locator.sessionsDir).sort()) {
    // Files not named `<timestamp>_<id>.jsonl` (subagent children: `<runId>/run-0/session.jsonl`) have their id in the header.
    const id = sessionIdFromFileName(file) ?? readSessionHeader(file)?.id;
    if (id === undefined || !id.startsWith(q)) continue;
    const files = byId.get(id) ?? [];
    files.push(file);
    byId.set(id, files);
  }
  const exact = byId.get(q);
  if (exact) return { ok: true, id: q, file: exact[0]! };
  const ids = [...byId.keys()].sort();
  if (ids.length === 0) return { ok: false, error: "not-found", query };
  if (ids.length > 1) return { ok: false, error: "ambiguous", query, matches: ids };
  return { ok: true, id: ids[0]!, file: byId.get(ids[0]!)![0]! };
}

export type SessionBinder =
  | {
      kind: "binder";
      sessionId: string;
      /** Pi's session file; OpenCode keeps its sessions in a database. */
      sessionFile: string | undefined;
      /** The session's own parent file, as in its header. */
      parentFile: string | undefined;
      rootId: string;
      rootFile: string | undefined;
      /** Only for OpenCode: what Pi's session header says about the root. */
      opencode?: { rootCwd: string; rootStartedAt: string };
      /** True when the session lives in its root's child folder. */
      isChild: boolean;
      /** Root session id of the binder this session's binder was forked from (the binder's link, also for a child). */
      forkedFrom: string | null;
    }
  | { kind: "none"; reason: "no-session-file" | "no-header" };

interface Root {
  id: string;
  file: string;
}

/** Root of the binder a session file belongs to (a child resolves through its parent chain). */
function resolveRoot(file: string, header: SessionHeader | undefined, locator: SessionLocator, seen: Set<string>): (Root & { forkedFrom: string | null; isChild: boolean }) | undefined {
  const key = resolve(file);
  if (seen.has(key)) return undefined;
  seen.add(key);
  const h = header ?? readSessionHeader(file);
  const id = h?.id ?? sessionIdFromFileName(file);
  if (id === undefined) return undefined;
  const parent = h?.parentSession;
  if (parent === undefined) return { id, file, forkedFrom: null, isChild: false };

  if (isInside(childFolderOf(parent), file)) {
    // A child: it is in its parent's folder, so it belongs to the parent's binder.
    const up = resolveRoot(parent, undefined, locator, seen);
    if (up) return { id: up.id, file: up.file, forkedFrom: up.forkedFrom, isChild: true };
    return { id, file, forkedFrom: null, isChild: false };
  }

  // A root (fork, clone, newSession({parentSession})). P may be a temp copy, so find the real parent by the id in its header.
  return { id, file, forkedFrom: findParentRootId(parent, locator, seen), isChild: false };
}

function findParentRootId(parentFile: string, locator: SessionLocator, seen: Set<string>): string | null {
  const parentHeader = readSessionHeader(parentFile);
  // The common case: the parent is a real session file in the sessions folder, so no scan is needed.
  if (parentHeader && isInside(locator.sessionsDir, parentFile)) {
    return resolveRoot(parentFile, parentHeader, locator, new Set(seen))?.id ?? null;
  }
  const candidates = new Set<string>();
  const parentHeaderId = parentHeader?.id;
  if (parentHeaderId) candidates.add(parentHeaderId);
  const nameId = sessionIdFromFileName(parentFile);
  if (nameId) candidates.add(nameId);
  for (const id of candidates) {
    const found = findSessionFile(id, locator);
    if (!found.ok || found.id !== id) continue;
    const root = resolveRoot(found.file, undefined, locator, new Set(seen));
    if (root) return root.id;
  }
  // The real file is not in the sessions folder: use P itself when it exists.
  const root = parentHeader ? resolveRoot(parentFile, parentHeader, locator, new Set(seen)) : undefined;
  return root ? root.id : null;
}

/**
 * Resolves the binder of a session.
 * `header` is the session's own header when the file may not be on disk yet (Pi writes it with the first assistant message).
 */
export function resolveSession(
  sessionFile: string | undefined,
  locator: SessionLocator,
  header?: SessionHeader,
): SessionBinder {
  if (!sessionFile) return { kind: "none", reason: "no-session-file" };
  const own = header ?? readSessionHeader(sessionFile);
  if (!own) return { kind: "none", reason: "no-header" };
  const root = resolveRoot(sessionFile, own, locator, new Set());
  if (!root) return { kind: "none", reason: "no-header" };
  return {
    kind: "binder",
    sessionId: own.id,
    sessionFile,
    parentFile: own.parentSession,
    rootId: root.id,
    rootFile: root.file,
    isChild: root.isChild,
    forkedFrom: root.forkedFrom,
  };
}

export function noBinderMessage(reason: "no-session-file" | "no-header"): string {
  return reason === "no-session-file"
    ? "This session has no session file (--no-session), so it has no binder."
    : "The session file has no readable header, so the binder cannot be found.";
}
