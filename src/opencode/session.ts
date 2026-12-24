import { join } from "node:path";
import { getAgentDir } from "../config.ts";
import type { SessionBinder } from "../sessions.ts";
import { bindCall } from "../tools/context.ts";
import type { Call, ToolEnv } from "../tools/context.ts";

/** What the binder uses of OpenCode's `Session.Info`. */
export interface OpencodeSession {
  id: string;
  parentID?: string | undefined;
  fork?: { sessionID: string } | undefined;
  location: { directory: string };
  time: { created: number };
}

/** Reads a session; rejects or returns undefined when there is none. */
export type GetSession = (sessionID: string) => Promise<OpencodeSession | undefined>;

/** The root of a session: its topmost parent. A deleted parent ends the walk. */
async function rootOf(session: OpencodeSession, get: GetSession): Promise<OpencodeSession> {
  const seen = new Set([session.id]);
  let root = session;
  while (root.parentID !== undefined && !seen.has(root.parentID)) {
    seen.add(root.parentID);
    const parent = await get(root.parentID).catch(() => undefined);
    if (!parent) break;
    root = parent;
  }
  return root;
}

export type OpencodeBinder = Extract<SessionBinder, { kind: "binder" }>;

/**
 * The binder of an OpenCode session: the one of its root session, as in Pi (`resolveSession`). A subagent is a child of the session
 * that started it. A fork is a root of its own, linked to the binder it was forked from.
 */
export async function resolveOpencodeSession(session: OpencodeSession, get: GetSession): Promise<OpencodeBinder> {
  const root = await rootOf(session, get);
  let forkedFrom: string | null = null;
  if (root.fork) {
    const source = await get(root.fork.sessionID).catch(() => undefined);
    // The binder of a deleted session is still there, so the link stays.
    forkedFrom = source ? (await rootOf(source, get)).id : root.fork.sessionID;
  }
  return {
    kind: "binder",
    sessionId: session.id,
    sessionFile: undefined,
    parentFile: undefined,
    rootId: root.id,
    rootFile: undefined,
    isChild: root.id !== session.id,
    forkedFrom,
    opencode: { rootCwd: root.location.directory, rootStartedAt: new Date(root.time.created).toISOString() },
  };
}

/** Where a write comes from. A subagent's events carry the name of its agent. */
export interface Writer {
  agent?: string;
  messageID?: string;
  model?: string | undefined;
}

/** Opens the binder that the user sees in a session: a subagent's view shows its root's binder, and the user edits that one's plan. */
export async function openRootCall(env: ToolEnv, get: GetSession, sessionID: string): Promise<Call> {
  const session = await get(sessionID);
  if (!session) throw new Error(`OpenCode has no session ${sessionID}`);
  return openOpencodeCall(env, get, (await rootOf(session, get)).id);
}

/** Opens the binder of an OpenCode session. */
export async function openOpencodeCall(env: ToolEnv, get: GetSession, sessionID: string, from: Writer = {}): Promise<Call> {
  const session = await get(sessionID);
  if (!session) throw new Error(`OpenCode has no session ${sessionID}`);
  const binder = await resolveOpencodeSession(session, get);
  return bindCall(env, env.config().config, {
    binder,
    cwd: session.location.directory,
    // A plan can also be copied from a Pi session.
    sessionsDir: join(getAgentDir(), "sessions"),
    writer: () => ({
      name: binder.isChild ? from.agent : undefined,
      model: from.model,
      entry: from.messageID,
    }),
  });
}
