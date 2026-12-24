import { loadConfig } from "../config.ts";
import type { BinderConfig, LoadedConfig, TabId } from "../config.ts";
import { SeenRevisions } from "../plan.ts";
import type { CopyPlanLookup, PlanContext } from "../plan.ts";
import { resolveSession, sessionsDirOf } from "../sessions.ts";
import type { SessionBinder, SessionHeader } from "../sessions.ts";
import { openBinder } from "../store.ts";
import type { Binder, GitProbe, WriterState } from "../store.ts";

/** The part of Pi's `ExtensionContext` the tools use. Pi's real context fits; tests pass a small fake. */
export interface ToolHost {
  cwd: string;
  model?: { provider: string; id: string } | undefined;
  sessionManager: {
    getSessionId(): string;
    getSessionFile(): string | undefined;
    getSessionDir(): string;
    getLeafId(): string | null;
    getSessionName(): string | undefined;
    getHeader?(): SessionHeader | null;
  };
  ui?: { notify(message: string, type?: "info" | "warning" | "error"): void } | undefined;
}

/** What `binder_enable` needs from Pi. */
export interface PiTools {
  getActiveTools(): string[];
  setActiveTools(names: string[]): void;
}

/** What the tools share across calls and sessions of one process of the host. */
export interface ToolEnv {
  /** The last plan revision each session has seen. */
  seen: SeenRevisions;
  /** Read on every call (it is cached by modification time). */
  config: () => LoadedConfig;
  /** Pi's agent dir, for tests; default: Pi's own. */
  agentDir?: string | undefined;
  git?: GitProbe | undefined;
  /** Sessions that already got the config warning. */
  warned: Set<string>;
  /** Sessions that wrote to their binder since the last `agent_settled` (the open-items message needs it). */
  wrote: Set<string>;
  /** Sessions whose plan the user edited in `/binder`: the agent has not been told yet. `before_agent_start` delivers the message and marks the plan seen. */
  planEdited: Set<string>;
  /** The last tab on show in `/binder`, by root session id: a binder opens on it again. */
  lastTabs: Map<string, TabId>;
}

export type PiEnv = ToolEnv & { pi: PiTools };

export const newToolEnv = (): ToolEnv => ({ seen: new SeenRevisions(), config: () => loadConfig(), warned: new Set(), wrote: new Set(), planEdited: new Set(), lastTabs: new Map() });

export const createToolEnv = (pi: PiTools, overrides: Partial<ToolEnv> = {}): PiEnv => ({ pi, ...newToolEnv(), ...overrides });

/** Everything one tool call works with. */
export interface Call {
  env: ToolEnv;
  config: BinderConfig;
  session: Extract<SessionBinder, { kind: "binder" }>;
  binder: Binder;
  plan: PlanContext;
  lookup: CopyPlanLookup;
}

/** The config warning, shown once per session. */
export function warnAboutConfig(env: ToolEnv, host: ToolHost, loaded: LoadedConfig): void {
  const id = host.sessionManager.getSessionId();
  if (!loaded.warning || env.warned.has(id)) return;
  env.warned.add(id);
  host.ui?.notify(loaded.warning, "warning");
}

/** The calling session, as its host describes it. */
export interface CallSession {
  /** `none` for a Pi session without a file. */
  binder: SessionBinder;
  cwd: string;
  writer: () => WriterState;
  /** Where Pi keeps its session files: a plan can be copied from any of them. */
  sessionsDir: string;
}

/** Opens the binder of a session (nothing is created until the first write). Throws `BinderError` when the session has none. */
export function bindCall(env: ToolEnv, config: BinderConfig, session: CallSession): Call {
  const stored = openBinder(session.binder, {
    storageDir: config.storageDir,
    cwd: session.cwd,
    artifacts: config.artifacts,
    writer: session.writer,
    ...(env.git ? { git: env.git } : {}),
  });
  if (session.binder.kind !== "binder") throw new Error("unreachable");
  const sessionId = session.binder.sessionId;
  // Every write goes through this wrapper, so the session is marked as having written.
  const binder: Binder = {
    ...stored,
    append(event) {
      const result = stored.append(event);
      env.wrote.add(sessionId);
      return result;
    },
    appendMany(events) {
      const results = stored.appendMany(events);
      if (events.length > 0) env.wrote.add(sessionId);
      return results;
    },
  };
  return {
    env,
    config,
    session: session.binder,
    binder,
    plan: { binder, sessionId, seen: env.seen },
    lookup: { storageDir: config.storageDir, sessionsDir: session.sessionsDir },
  };
}

/** Opens the binder of a Pi session. Throws `BinderError` for `--no-session`. */
export function openCall(env: ToolEnv, host: ToolHost): Call {
  const loaded = env.config();
  warnAboutConfig(env, host, loaded);
  const sm = host.sessionManager;
  const sessionsDir = sessionsDirOf(sm, env.agentDir);
  const header = sm.getHeader?.() ?? undefined;
  return bindCall(env, loaded.config, {
    binder: resolveSession(sm.getSessionFile(), { sessionsDir }, header),
    cwd: host.cwd,
    sessionsDir,
    writer: () => ({
      name: sm.getSessionName(),
      model: host.model ? `${host.model.provider}/${host.model.id}` : undefined,
      entry: sm.getLeafId() ?? undefined,
    }),
  });
}

/** Like `openCall`, but `undefined` when the session has no binder (`--no-session`). */
export function tryCall(env: ToolEnv, host: ToolHost): Call | undefined {
  try {
    return openCall(env, host);
  } catch {
    return undefined;
  }
}
