import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { CHILD_LINE, openItemsText, registerHooks } from "../src/hooks.ts";
import { buildStatus } from "../src/tools/read.ts";
import { BINDER_TOOL_NAMES, openCall } from "../src/tools/index.ts";
import { childOf, makeRig, planDoc, text } from "./tools-helpers.ts";
import type { Rig } from "./tools-helpers.ts";
import { plain } from "./tui-helpers.ts";

let rig: Rig;
afterEach(() => rig && rmSync(rig.tmp, { recursive: true, force: true }));

interface Sent {
  message: { customType: string; content: string; display: boolean };
  options: { deliverAs?: string };
}

/** The hooks on a fake Pi that shares the rig's tool state. */
function setup(options: { enable?: "auto" | "always" | "manual"; nudge?: boolean; active?: string[] } = {}) {
  rig = makeRig(options.active ? { active: options.active } : {});
  rig.config.value = { config: { ...rig.config.value.config, enable: options.enable ?? "auto", openItemsNudge: options.nudge ?? true } };
  const handlers = new Map<string, (event: any, ctx: any) => any>();
  const sent: Sent[] = [];
  registerHooks(
    {
      on: ((name: string, handler: any) => void handlers.set(name, handler)) as never,
      sendMessage: ((message: any, options: any) => void sent.push({ message, options })) as never,
      getActiveTools: rig.env.pi.getActiveTools,
      setActiveTools: rig.env.pi.setActiveTools,
    },
    rig.env,
  );
  /** A context with entries: `messages` is how many messages the session already has. */
  const ctx = (session = rig.root, messages = 0) => {
    const host = rig.host(session);
    return { ...host, sessionManager: { ...host.sessionManager, getEntries: () => Array.from({ length: messages }, () => ({ type: "message" })) } };
  };
  const fire = (name: string, event: object = {}, c: object = ctx()) => handlers.get(name)!(event, c);
  return { sent, ctx, fire };
}

const enabled = () => BINDER_TOOL_NAMES.every((n) => rig.active.includes(n));
const steps = [{ n: 1, title: "Store" }, { n: 2, title: "Tools" }];

describe("auto-enable at session_start", () => {
  it('"auto" turns the tools on when the binder exists, also for a child of a root with a binder', async () => {
    const { fire, ctx } = setup();
    fire("session_start", { reason: "startup" });
    expect(enabled()).toBe(false);
    await rig.call("binder_add_findings", { findings: [{ title: "F" }] });
    fire("session_start", { reason: "startup" });
    expect(enabled()).toBe(true);

    rig.active.splice(0, rig.active.length, "read", "binder_enable");
    fire("session_start", { reason: "startup" }, ctx(childOf(rig)));
    expect(enabled()).toBe(true);
  });

  it("does not create a binder", () => {
    const { fire } = setup({ enable: "always" });
    fire("session_start", { reason: "startup" });
    expect(rig.events()).toEqual([]);
  });

  it('"always" turns them on in every session, also without a session file', () => {
    const { fire, ctx } = setup({ enable: "always" });
    fire("session_start", { reason: "startup" });
    expect(enabled()).toBe(true);
    rig.active.splice(0, rig.active.length, "read");
    const noSession = ctx();
    noSession.sessionManager.getSessionFile = () => undefined as never;
    fire("session_start", { reason: "startup" }, noSession);
    expect(enabled()).toBe(true);
  });

  it('"manual" never turns them on', async () => {
    const { fire } = setup({ enable: "manual" });
    await rig.call("binder_add_findings", { findings: [{ title: "F" }] });
    fire("session_start", { reason: "resume" });
    expect(enabled()).toBe(false);
  });

  it('"auto" without a session file does nothing and does not throw', () => {
    const { fire, ctx } = setup();
    const noSession = ctx();
    noSession.sessionManager.getSessionFile = () => undefined as never;
    expect(() => fire("session_start", { reason: "startup" }, noSession)).not.toThrow();
    expect(enabled()).toBe(false);
  });
});

describe("messages after compaction and resume", () => {
  /** What `before_agent_start` adds to the next prompt. */
  const nextMessage = (fire: (name: string, event?: object, c?: object) => any, c?: object) =>
    fire("before_agent_start", { systemPromptOptions: { promptGuidelines: [] } }, c)?.message;

  it("compaction: nothing without a binder; steer right away when the turn is retried; else one message with the next prompt", async () => {
    const { fire, sent } = setup();
    fire("session_compact", { willRetry: false });
    expect(nextMessage(fire)).toBeUndefined();
    expect(sent).toEqual([]);

    await rig.call("binder_write_plan", { markdown: planDoc("# P", steps) });
    fire("session_compact", { willRetry: true });
    const status = buildStatus(openCall(rig.env, rig.host()).binder).text;
    expect(sent).toEqual([{ message: { customType: "binder-status", content: status, display: true }, options: { deliverAs: "steer" } }]);
    expect(nextMessage(fire)).toBeUndefined();

    fire("session_compact", { willRetry: false });
    expect(sent).toHaveLength(1); // nothing is queued; the message is built at the next prompt
    expect(nextMessage(fire)).toEqual({ customType: "binder-status", content: status, display: true });
    expect(nextMessage(fire)).toBeUndefined();
    expect(status).toContain("Plan: P");
  });

  it("the status message is built at the next prompt, and marks the plan as seen", async () => {
    const { fire, ctx } = setup();
    await rig.call("binder_write_plan", { markdown: planDoc("", [{ n: 1, title: "A" }]) });
    const child = childOf(rig);
    fire("session_start", { reason: "startup" }, ctx(child));
    fire("session_compact", { willRetry: false }, ctx(child));
    await rig.call("binder_write_plan", { markdown: planDoc("", [{ n: 1, title: "A" }, { n: 2, title: "B" }]) });
    const message = nextMessage(fire, ctx(child));
    expect(message.content).toContain("B");
    expect(text(await rig.call("binder_update_step", { step: 2, action: "start" }, rig.host(child)))).toBe("Saved.");
  });

  it('resume: "resume" and "startup" with old messages give one status message with the next prompt', async () => {
    const { fire, sent, ctx } = setup();
    await rig.call("binder_write_plan", { markdown: planDoc("", steps) });
    fire("session_start", { reason: "resume" }, ctx(rig.root, 3));
    fire("session_start", { reason: "startup" }, ctx(rig.root, 3));
    expect(sent).toEqual([]);
    const message = nextMessage(fire);
    expect(message.customType).toBe("binder-status");
    expect(message.content).toContain("Plan: Plan · revision 1");
    expect(nextMessage(fire)).toBeUndefined();
  });

  it("resume and compaction before the first prompt give one message, with the current state", async () => {
    const { fire, sent, ctx } = setup();
    await rig.call("binder_write_plan", { markdown: planDoc("", steps) });
    fire("session_start", { reason: "resume" }, ctx(rig.root, 3));
    fire("session_compact", { willRetry: false });
    fire("session_compact", { willRetry: false });
    await rig.call("binder_update_step", { step: 1, action: "start" });
    const message = nextMessage(fire);
    expect(message.content).toContain(buildStatus(openCall(rig.env, rig.host()).binder).text);
    expect(nextMessage(fire)).toBeUndefined();
    expect(sent).toEqual([]);
  });

  it("resume: nothing for a fresh session, without a binder, or for other reasons", async () => {
    const { fire, sent, ctx } = setup();
    fire("session_start", { reason: "resume" }, ctx(rig.root, 3)); // no binder
    await rig.call("binder_write_plan", { markdown: planDoc("", steps) });
    fire("session_start", { reason: "startup" }, ctx(rig.root, 0)); // no messages
    for (const reason of ["new", "fork", "reload"]) fire("session_start", { reason }, ctx(rig.root, 3));
    expect(sent).toEqual([]);
    expect(nextMessage(fire)).toBeUndefined();
  });
});

describe("child without the tools", () => {
  it("adds the line to the prompt guidelines of a child without binder tools only; never forces the prompt", async () => {
    const { fire, ctx } = setup();
    const child = ctx(childOf(rig));
    const event = () => ({ systemPromptOptions: { promptGuidelines: ["Be brief."] } });
    const e1 = event();
    expect(fire("before_agent_start", e1, child)).toBeUndefined();
    expect(e1.systemPromptOptions.promptGuidelines).toEqual(["Be brief.", CHILD_LINE]);
    expect(CHILD_LINE).toBe("Put your findings in your final answer.");

    // a root session without the tools: nothing
    const e2 = event();
    expect(fire("before_agent_start", e2, ctx())).toBeUndefined();
    expect(e2.systemPromptOptions.promptGuidelines).toEqual(["Be brief."]);
    // a child with the tools: nothing
    rig.active.push(...BINDER_TOOL_NAMES);
    const e3 = event();
    expect(fire("before_agent_start", e3, child)).toBeUndefined();
    expect(e3.systemPromptOptions.promptGuidelines).toEqual(["Be brief."]);
  });
});

describe("open items", () => {
  const ids = () => rig.events().filter((e) => e.type === "finding").map((e) => e.id);

  it("sends one binder-open-items message after a run that wrote and left items open", async () => {
    const { fire, sent } = setup();
    await rig.call("binder_write_plan", { markdown: planDoc("", [...steps, { n: 3, title: "Docs" }]) });
    await rig.call("binder_update_step", { step: 1, action: "start" });
    await rig.call("binder_update_step", { step: 3, action: "start" });
    await rig.call("binder_update_step", { step: 3, action: "block", note: "waits" });
    await rig.call("binder_add_findings", { findings: [{ title: "Race in manifest create" }, { title: "Blocked one" }, { title: "Done one" }] });
    const [open, blocked, done] = ids();
    await rig.call("binder_update_finding", { id: blocked, action: "block", note: "waits" });
    await rig.call("binder_update_finding", { id: done, action: "resolve" });

    fire("agent_settled", { aborted: false });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      message: {
        customType: "binder-open-items",
        content: `Binder items still open: step 1 in progress; ${open} Race in manifest create (open).\nClose them with binder_update_step, or binder_update_finding, or say why they stay open.`,
        display: true,
      },
      options: { deliverAs: "nextTurn" },
    });

    // the flag is reset: a run that wrote nothing sends nothing
    fire("agent_settled", { aborted: false });
    expect(sent).toHaveLength(1);
  });

  it("sends nothing when the session wrote nothing in the run, even if items are open", async () => {
    const { fire, sent, ctx } = setup();
    await rig.call("binder_add_findings", { findings: [{ title: "F" }] }, rig.host(childOf(rig))); // another session wrote
    fire("agent_settled", {}, ctx());
    expect(sent).toEqual([]);
    // a read is not a write
    await rig.call("binder_status");
    fire("agent_settled", {}, ctx());
    expect(sent).toEqual([]);
  });

  it("a child that wrote gets the message for its own run", async () => {
    const { fire, sent, ctx } = setup();
    const child = childOf(rig);
    await rig.call("binder_add_findings", { findings: [{ title: "F" }] }, rig.host(child));
    fire("agent_settled", {}, ctx(child));
    expect(sent.map((s) => s.message.customType)).toEqual(["binder-open-items"]);
  });

  it("sends nothing when nothing is open, or when openItemsNudge is false", async () => {
    const { fire, sent } = setup();
    await rig.call("binder_add_findings", { findings: [{ title: "F" }] });
    await rig.call("binder_update_finding", { id: ids()[0], action: "resolve" });
    fire("agent_settled", {});
    expect(sent).toEqual([]);

    rig.config.value = { config: { ...rig.config.value.config, openItemsNudge: false } };
    await rig.call("binder_add_findings", { findings: [{ title: "G" }] });
    fire("agent_settled", {});
    expect(sent).toEqual([]);
    // the flag was reset anyway: turning the nudge on does not send for the earlier run
    rig.config.value = { config: { ...rig.config.value.config, openItemsNudge: true } };
    fire("agent_settled", {});
    expect(sent).toEqual([]);
  });

  it("openItemsText lists at most 20 items and says how many are left", async () => {
    setup();
    await rig.call("binder_add_findings", { findings: Array.from({ length: 22 }, (_, i) => ({ title: `Finding ${i}` })) });
    const out = openItemsText(rig.events())!;
    expect(out).toContain("(open); … and 2 more.");
    expect(out.split("(open)")).toHaveLength(21);
    expect(openItemsText([])).toBeUndefined();
  });
});

describe("the user's plan edit (binder-plan-edited)", () => {
  it("marks the plan seen when the next prompt starts, not before; session_start forgets it", async () => {
    const { fire } = setup();
    await rig.call("binder_write_plan", { markdown: planDoc("# One", steps) });
    const id = rig.root.sessionId;
    // the edit: revision 2 by the user, and the session is owed the message
    openCall(rig.env, rig.host()).binder.append({ type: "plan", markdown: "# Two", steps, reset: [], author: { kind: "human", name: "User" } });
    rig.env.planEdited.add(id);
    expect(rig.env.seen.get(id)).toBe(1);
    fire("before_agent_start", { systemPromptOptions: { promptGuidelines: [] } });
    expect(rig.env.seen.get(id)).toBe(2);
    expect(rig.env.planEdited.has(id)).toBe(false);
    // the agent can write now
    expect(text(await rig.call("binder_write_plan", { markdown: planDoc("# Three", steps) }))).toBe("Plan saved.");

    rig.env.planEdited.add(id);
    fire("session_start", { reason: "startup" });
    expect(rig.env.planEdited.has(id)).toBe(false);
  });
});

describe("the footer status", () => {
  /** A context with a UI: what `setStatus` got last is in `footer.text`. */
  function withUi(fire: ReturnType<typeof setup>["fire"], ctx: ReturnType<typeof setup>["ctx"]) {
    const footer: { text: string | undefined; calls: number } = { text: undefined, calls: 0 };
    const c = ctx();
    const ui = { ...c.ui, theme: plain, setStatus: (key: string, value: string | undefined) => void ((footer.calls += 1), expect(key).toBe("binder"), (footer.text = value)) };
    const uiCtx = { ...c, hasUI: true, ui };
    return { footer, fire: (name: string, event: object = {}) => fire(name, event, uiCtx) };
  }

  it("shows steps, open findings, failed checks and the PR, after binder tool calls", async () => {
    const s = setup();
    const { footer, fire } = withUi(s.fire, s.ctx);
    fire("session_start", { reason: "startup" });
    expect(footer.text).toBeUndefined(); // no binder yet

    await rig.call("binder_write_plan", { markdown: planDoc("# P", steps) });
    await rig.call("binder_update_step", { step: 1, action: "resolve" });
    await rig.call("binder_add_findings", { findings: [{ title: "F" }] });
    await rig.call("binder_add_verifications", { verifications: [{ title: "npm test", result: "fail" }] });
    await rig.call("binder_add_records", { records: [{ type: "pr", url: "https://github.com/o/r/pull/36" }] });
    fire("tool_execution_end", { toolName: "bash" });
    expect(footer.text).toBeUndefined(); // other tools leave it alone
    fire("tool_execution_end", { toolName: "binder_add_records" });
    expect(footer.text).toBe("◐ 1/2 !1 ✗1 #36");

    await rig.call("binder_update_step", { step: 2, action: "block", note: "waits" });
    fire("agent_settled");
    expect(footer.text).toBe("⊘ 1/2 !1 ✗1 #36");
  });

  it("is cleared with footerStatus: false, and not touched without a UI", async () => {
    const s = setup();
    const { footer, fire } = withUi(s.fire, s.ctx);
    await rig.call("binder_add_findings", { findings: [{ title: "F" }] });
    fire("session_start", { reason: "startup" });
    expect(footer.text).toBe("!1");

    rig.config.value = { config: { ...rig.config.value.config, footerStatus: false } };
    fire("tool_execution_end", { toolName: "binder_add_findings" });
    expect(footer.text).toBeUndefined();

    const calls = footer.calls;
    s.fire("agent_settled"); // the plain test context has no UI
    expect(footer.calls).toBe(calls);
  });
});
