import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { deriveCached } from "./derive.ts";
import type { BinderEvent } from "./store.ts";
import { BINDER_TOOL_NAMES, enableBinderTools, tryCall } from "./tools/index.ts";
import type { Call, ToolEnv, ToolHost } from "./tools/index.ts";
import { clip } from "./tools/format.ts";
import { buildStatus } from "./tools/read.ts";
import { titleOf } from "./tools/validate.ts";
import { refreshFooterStatus } from "./tui/status.ts";
import type { StatusHost } from "./tui/status.ts";

/** What the hooks use of Pi's `ExtensionAPI`. */
export type HooksPi = Pick<ExtensionAPI, "on" | "sendMessage" | "getActiveTools" | "setActiveTools">;

/** The part of Pi's context the hooks use, on top of what the tools use. */
export type HookHost = ToolHost & { sessionManager: { getEntries(): readonly { type: string }[] } };

/** The line that goes into the system prompt rules of a child session that cannot write to the binder. */
export const CHILD_LINE = "Put your findings in your final answer.";

const MAX_OPEN_ITEMS = 20;

/** The `binder-open-items` text, or `undefined` when nothing is open. `blocked` steps and findings are left out. */
export function openItemsText(events: readonly BinderEvent[]): string | undefined {
  const d = deriveCached(events);
  const items = [
    ...d.currentSteps.filter((s) => s.status === "in_progress").map((s) => `step ${s.n} in progress`),
    ...d.findings.filter((f) => f.state === "open").map((f) => `${f.id} ${clip(titleOf(f.latest), 80)} (open)`),
  ];
  if (items.length === 0) return undefined;
  const shown = items.slice(0, MAX_OPEN_ITEMS);
  if (items.length > shown.length) shown.push(`… and ${items.length - shown.length} more`);
  return `Binder items still open: ${shown.join("; ")}.\nClose them with binder_update_step, or binder_update_finding, or say why they stay open.`;
}

/** Registers the hooks that turn the tools on and put the binder state into the context (see "Context injection"). */
export function registerHooks(pi: HooksPi, env: ToolEnv): void {
  const send = (customType: string, content: string, deliverAs: "steer" | "nextTurn") =>
    pi.sendMessage({ customType, content, display: true }, { deliverAs });

  /** Sessions that are owed a `binder-status` message with their next prompt (after resume, after compaction). */
  const statusPending = new Set<string>();

  pi.on("session_start", (event, ctx) => {
    const host = ctx as unknown as HookHost;
    const id = host.sessionManager.getSessionId();
    const call = tryCall(env, host);
    env.wrote.delete(id);
    statusPending.delete(id);
    env.planEdited.delete(id);
    const exists = call?.binder.exists() === true;

    // Auto-enable. Pi restores the active tools on resume itself; this is for sessions that never turned them on.
    const { enable } = env.config().config;
    if (enable === "always" || (enable === "auto" && exists)) enableBinderTools(pi);
    refreshFooterStatus(env, ctx as unknown as StatusHost);

    if (!call) return;
    // The session has seen the plan as it is now (the stale-plan check starts here).
    env.seen.markCurrent(call.session.sessionId, call.binder.events());
    // `/resume` inside Pi, and `pi -c` / `pi --session` (reason "startup" with the old entries).
    const resumed = event.reason === "resume" || event.reason === "startup";
    if (resumed && exists && host.sessionManager.getEntries().some((e) => e.type === "message")) statusPending.add(id);
  });

  pi.on("session_compact", (event, ctx) => {
    const host = ctx as unknown as HookHost;
    const call = tryCall(env, host);
    if (!call?.binder.exists()) return;
    const id = host.sessionManager.getSessionId();
    if (event.willRetry) {
      // The run goes on: the retried turn picks the message up. It is built now, so it is the current state.
      statusPending.delete(id);
      pi.sendMessage({ customType: "binder-status", content: buildStatus(call.binder).text, display: true }, { deliverAs: "steer" });
      env.seen.markCurrent(call.session.sessionId, call.binder.events());
    } else {
      // The next prompt carries it, built then (one message, however many compactions or resumes came before).
      statusPending.add(id);
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    const host = ctx as unknown as HookHost;
    const call = tryCall(env, host);
    if (!call) return;

    if (call.session.isChild) {
      const active = pi.getActiveTools();
      if (!BINDER_TOOL_NAMES.some((name) => active.includes(name))) event.systemPromptOptions.promptGuidelines.push(CHILD_LINE);
    }

    const id = host.sessionManager.getSessionId();
    // The `binder-plan-edited` message of the user's plan edit goes out with this prompt: the plan counts as seen from now on.
    if (env.planEdited.delete(id)) env.seen.markCurrent(call.session.sessionId, call.binder.events());
    if (!statusPending.delete(id) || !call.binder.exists()) return;
    const message = { customType: "binder-status", content: buildStatus(call.binder).text, display: true };
    env.seen.markCurrent(call.session.sessionId, call.binder.events());
    return { message };
  });

  // The footer status follows the binder tools' writes; `agent_settled` also picks up what child sessions wrote.
  pi.on("tool_execution_end", (event, ctx) => {
    if ((BINDER_TOOL_NAMES as readonly string[]).includes(event.toolName)) refreshFooterStatus(env, ctx as unknown as StatusHost);
  });

  pi.on("agent_settled", (_event, ctx) => {
    const host = ctx as unknown as HookHost;
    refreshFooterStatus(env, ctx as unknown as StatusHost);
    // Resets the flag too, so the next run starts clean.
    if (!env.wrote.delete(host.sessionManager.getSessionId())) return;
    if (!env.config().config.openItemsNudge) return;
    const call = tryCall(env, host);
    const text = call && openItemsText(call.binder.events());
    if (text) send("binder-open-items", text, "nextTurn");
  });
}
