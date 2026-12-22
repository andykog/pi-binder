import { loadConfig } from "../config.ts";
import type { BinderConfig, LoadedConfig, TabId } from "../config.ts";
import { SeenRevisions } from "../plan.ts";
import type { CopyPlanLookup, PlanContext } from "../plan.ts";
import { resolveSession, sessionsDirOf } from "../sessions.ts";
import type { SessionBinder, SessionHeader } from "../sessions.ts";
import { openBinder } from "../store.ts";
import type { Binder, GitProbe } from "../store.ts";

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

/** What the tools share across calls and sessions of one Pi process. */
export interface ToolEnv {
  /** Only what `binder_enable` needs from Pi. */
  pi: { getActiveTools(): string[]; setActiveTools(names: string[]): void };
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

export function createToolEnv(pi: ToolEnv["pi"], overrides: Partial<Omit<ToolEnv, "pi">> = {}): ToolEnv {
  return { pi, seen: new SeenRevisions(), config: () => loadConfig(), warned: new Set(), wrote: new Set(), planEdited: new Set(), lastTabs: new Map(), ...overrides };
}

/** Everything one tool call works with. */
export interface Call {
  env: ToolEnv;
  host: ToolHost;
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

/** Resolves the session's binder (nothing is created until the first write). Throws `BinderError` for `--no-session`. */
export function openCall(env: ToolEnv, host: ToolHost): Call {
  const loaded = env.config();
  warnAboutConfig(env, host, loaded);
  const config = loaded.config;
  const sm = host.sessionManager;
  const sessionsDir = sessionsDirOf(sm, env.agentDir);
  const header = sm.getHeader?.() ?? undefined;
  const resolved = resolveSession(sm.getSessionFile(), { sessionsDir }, header);
  // `openBinder` throws the "no session file" error for `--no-session`.
  const stored = openBinder(resolved, {
    storageDir: config.storageDir,
    cwd: host.cwd,
    artifacts: config.artifacts,
    writer: () => ({
      name: sm.getSessionName(),
      model: host.model ? `${host.model.provider}/${host.model.id}` : undefined,
      entry: sm.getLeafId() ?? undefined,
    }),
    ...(env.git ? { git: env.git } : {}),
  });
  if (resolved.kind !== "binder") throw new Error("unreachable");
  const sessionId = resolved.sessionId;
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
    host,
    config,
    session: resolved,
    binder,
    plan: { binder, sessionId, seen: env.seen },
    lookup: { storageDir: config.storageDir, sessionsDir },
  };
}

/** Like `openCall`, but `undefined` when the session has no binder (`--no-session`). */
export function tryCall(env: ToolEnv, host: ToolHost): Call | undefined {
  try {
    return openCall(env, host);
  } catch {
    return undefined;
  }
}
