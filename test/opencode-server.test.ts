import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "../src/opencode/index.ts";
import { StepMessages } from "../src/opencode/messages.ts";
import type { StepMessage } from "../src/opencode/messages.ts";
import { viewerProblem } from "../src/opencode/rpc.ts";
import { openOpencodeCall, resolveOpencodeSession } from "../src/opencode/session.ts";
import type { GetSession, OpencodeSession } from "../src/opencode/session.ts";
import { opencodeTools, toolRules } from "../src/opencode/tools.ts";
import { fromDoc, toDoc } from "../src/plan-doc.ts";
import { deriveCached } from "../src/derive.ts";
import { readManifest } from "../src/store.ts";
import { newToolEnv } from "../src/tools/context.ts";
import type { Call, ToolEnv } from "../src/tools/context.ts";
import { BINDER_TOOL_NAMES } from "../src/tools/index.ts";
import { loadBinderModel } from "../src/view/model.ts";
import { storeHumanPlan } from "../src/view/plan-edit.ts";
import { makeTempDir } from "./helpers.ts";
import { fakeGit } from "./store-helpers.ts";

const PLAN = "# Plan\n\nText\n\n<!--[ step 1 ]-->\n## One\n\n<!--[ step 2 ]-->\n## Two\n";

let tmp: string;
let env: ToolEnv;
let sessions: Map<string, OpencodeSession>;
const get: GetSession = async (id) => {
  const session = sessions.get(id);
  if (!session) throw new Error("not found");
  return session;
};
const add = (id: string, more: Partial<OpencodeSession> = {}) => sessions.set(id, { id, location: { directory: join(tmp, "repo") }, time: { created: Date.UTC(2026, 0, 2) }, ...more });

beforeEach(() => {
  tmp = makeTempDir();
  sessions = new Map();
  env = {
    ...newToolEnv(),
    git: fakeGit(),
    config: () => ({ config: { editor: undefined, enable: "always", openItemsNudge: false, footerStatus: true, storageDir: join(tmp, "binders"), artifacts: "move", shortcut: false, opencodeShortcut: false, defaultTab: "timeline" } }),
  };
  add("ses_root");
  add("ses_child", { parentID: "ses_root" });
});
afterEach(() => {
  delete process.env.PI_CODING_AGENT_DIR;
});

const open = (id: string): Promise<Call> => openOpencodeCall(env, get, id);
const run = async (id: string, name: string, input: unknown, agent = "build"): Promise<string> => {
  const tool = opencodeTools((caller) => openOpencodeCall(env, get, caller.sessionID, { ...caller, model: "acme/large" })).find((t) => t.name === name)!;
  const result = await tool.execute(input as never, { sessionID: id, agent, messageID: "msg_1" } as never);
  return result.content as string;
};

describe("OpenCode sessions", () => {
  it("puts a subagent, at any depth, into its root's binder", async () => {
    add("ses_grand", { parentID: "ses_child" });
    expect(await resolveOpencodeSession(sessions.get("ses_grand")!, get)).toMatchObject({ sessionId: "ses_grand", rootId: "ses_root", isChild: true, forkedFrom: null });
    expect(await resolveOpencodeSession(sessions.get("ses_root")!, get)).toMatchObject({ rootId: "ses_root", isChild: false });
  });

  it("gives a fork its own binder, linked to the root it was forked from", async () => {
    add("ses_fork", { fork: { sessionID: "ses_child" } });
    add("ses_orphan", { fork: { sessionID: "ses_gone" } });
    expect(await resolveOpencodeSession(sessions.get("ses_fork")!, get)).toMatchObject({ rootId: "ses_fork", isChild: false, forkedFrom: "ses_root" });
    expect(await resolveOpencodeSession(sessions.get("ses_orphan")!, get)).toMatchObject({ forkedFrom: "ses_gone" });
  });

  it("ends at a deleted parent, and at a parent loop", async () => {
    add("ses_a", { parentID: "ses_gone" });
    add("ses_b", { parentID: "ses_c" });
    add("ses_c", { parentID: "ses_b" });
    expect(await resolveOpencodeSession(sessions.get("ses_a")!, get)).toMatchObject({ rootId: "ses_a", isChild: false });
    expect(await resolveOpencodeSession(sessions.get("ses_b")!, get)).toMatchObject({ rootId: "ses_c" });
  });

  it("writes a manifest without a session file, which Pi's viewer opens", async () => {
    await run("ses_root", "binder_write_plan", { markdown: PLAN });
    await run("ses_child", "binder_add_findings", { findings: [{ title: "Bug" }] }, "reviewer");
    const dir = join(tmp, "binders", "ses_root");
    expect(readManifest(dir)).toMatchObject({ host: "opencode", root_session_id: "ses_root", cwd: join(tmp, "repo"), started_at: "2026-01-02T00:00:00.000Z", forked_from: null });
    expect(readFileSync(join(dir, "manifest.json"), "utf8")).not.toContain("root_session_file");
    const model = loadBinderModel(join(tmp, "binders"), "ses_root")!;
    expect(model.d.currentSteps.map((s) => s.title)).toEqual(["One", "Two"]);
    expect(model.d.findings[0]!.event).toMatchObject({ session: "ses_child", author: { kind: "agent", name: "reviewer" }, recorded_by: { name: "reviewer", model: "acme/large" }, entry: "msg_1" });
  });
});

describe("OpenCode tools", () => {
  it("are all the binder tools but binder_enable, called directly", () => {
    const list = opencodeTools(() => open("ses_root"));
    expect(list.map((t) => t.name).sort()).toEqual([...BINDER_TOOL_NAMES].sort());
    expect(list.every((t) => t.options?.codemode === false)).toBe(true);
  });

  it("move an attached file into the binder, from the session's folder", async () => {
    mkdirSync(join(tmp, "repo"), { recursive: true });
    writeFileSync(join(tmp, "repo", "log.txt"), "ok");
    await run("ses_root", "binder_add_verifications", { verifications: [{ title: "npm test", result: "pass", artifacts: [{ path: "log.txt" }] }] });
    expect(existsSync(join(tmp, "repo", "log.txt"))).toBe(false);
  });

  it("copy a plan from another binder by the start of its id", async () => {
    process.env.PI_CODING_AGENT_DIR = join(tmp, "agent");
    add("ses_other");
    await run("ses_root", "binder_write_plan", { markdown: PLAN });
    expect(await run("ses_other", "binder_write_plan", { copy_from_session_id: "ses_ro" })).toContain("1 One");
    add("ses_third");
    await expect(run("ses_third", "binder_write_plan", { copy_from_session_id: "ses_" })).rejects.toThrow(/matches several/);
  });

  it("have rules only for the tools that a request has", () => {
    expect(toolRules(() => false)).toBeUndefined();
    expect(toolRules(() => true)).toContain("binder_write_plan");
    expect(toolRules((name) => name === "binder_status") ?? "").not.toContain("binder_add_records");
  });
});

describe("messages before a step", () => {
  const edit = async (id: string, change: (doc: string) => string) => {
    // The viewer is another process: it has an env of its own.
    const call = await openOpencodeCall({ ...env, ...newToolEnv(), config: env.config, git: env.git }, get, id);
    const latest = deriveCached(call.binder.events()).revisions.at(-1)!;
    const parsed = fromDoc(change(toDoc(latest.markdown, latest.steps)), latest);
    if ("error" in parsed) throw new Error(parsed.error);
    storeHumanPlan(call, parsed, () => {});
  };

  it("are none in a new session", async () => {
    const messages = new StepMessages();
    expect(messages.next(await open("ses_root"))).toEqual([]);
    await run("ses_root", "binder_write_plan", { markdown: PLAN });
    expect(messages.next(await open("ses_root"))).toEqual([]);
  });

  it("are the status after a resume, once, and not in a subagent that just started", async () => {
    await run("ses_root", "binder_write_plan", { markdown: PLAN });
    const messages = new StepMessages();
    expect(messages.next(await open("ses_root"))).toEqual([{ text: expect.stringContaining("One"), description: "Binder status" }]);
    expect(messages.next(await open("ses_root"))).toEqual([]);
    expect(messages.next(await open("ses_child"))).toEqual([]);
  });

  it("are the status after a compaction", async () => {
    const messages = new StepMessages();
    messages.next(await open("ses_root"));
    messages.compacting("ses_root");
    expect(messages.next(await open("ses_root"))).toEqual([]); // no binder yet
    await run("ses_root", "binder_write_plan", { markdown: PLAN });
    messages.compacting("ses_root");
    expect(messages.next(await open("ses_root")).map((m) => m.description)).toEqual(["Binder status"]);
    expect(messages.next(await open("ses_root"))).toEqual([]);
  });

  it("are the diff of the user's plan edit", async () => {
    const messages = new StepMessages();
    messages.next(await open("ses_root"));
    await run("ses_root", "binder_write_plan", { markdown: PLAN });
    await run("ses_root", "binder_update_step", { step: 2, action: "start" });
    await edit("ses_root", (doc) => doc.replace("## Two", "## Two, better"));
    const [message] = messages.next(await open("ses_root")) as [StepMessage];
    expect(message.text).toContain("The user edited the plan.");
    expect(message.text).toMatch(/\+ *\d+ ## Two, better/);
    expect(message.text).toContain("Step 2 was reset to pending");
    expect(messages.next(await open("ses_root"))).toEqual([]);
  });

  it("are the diff also when the agent's write was rejected for it, or it read the status", async () => {
    const messages = new StepMessages();
    messages.next(await open("ses_root"));
    await run("ses_root", "binder_write_plan", { markdown: PLAN });
    await edit("ses_root", (doc) => doc.replace("Text", "New text"));
    await expect(run("ses_root", "binder_write_plan", { markdown: PLAN })).rejects.toThrow();
    await run("ses_root", "binder_status", {});
    expect(messages.next(await open("ses_root"))[0]!.text).toMatch(/\+ *\d+ New text/);
  });

  it("say when the agent's plan replaced the user's edit before the agent knew of it", async () => {
    const messages = new StepMessages();
    messages.next(await open("ses_root"));
    await run("ses_root", "binder_write_plan", { markdown: PLAN });
    await edit("ses_root", (doc) => doc.replace("Text", "New text"));
    await run("ses_root", "binder_status", {});
    await run("ses_root", "binder_write_plan", { markdown: PLAN });
    const [message] = messages.next(await open("ses_root")) as [StepMessage];
    expect(message.text).toMatch(/\+ *\d+ New text/);
    expect(message.text).toContain("written again after this edit (revision 3)");
  });

  it("are the status and the diff when the user edited before a resume or a compaction", async () => {
    await run("ses_root", "binder_write_plan", { markdown: PLAN });
    await edit("ses_root", (doc) => doc.replace("Text", "New text"));
    const messages = new StepMessages();
    const both = ["Binder status", "Plan edited by the user"];
    expect(messages.next(await open("ses_root")).map((m) => m.description)).toEqual(both);
    expect(messages.next(await open("ses_root"))).toEqual([]);
    await edit("ses_root", (doc) => doc.replace("New", "Newer"));
    messages.compacting("ses_root");
    expect(messages.next(await open("ses_root")).map((m) => m.description)).toEqual(both);
  });
});

describe("the plugin", () => {
  it("connects the tools, the rules, the messages and the viewer's call to OpenCode", async () => {
    process.env.PI_CODING_AGENT_DIR = join(tmp, "agent");
    mkdirSync(join(tmp, "agent"), { recursive: true });
    writeFileSync(join(tmp, "agent", "pi-binder.json"), JSON.stringify({ storageDir: join(tmp, "binders") }));
    const added: { name: string; execute(input: unknown, context: unknown): Promise<{ content: string }> }[] = [];
    const hooks = new Map<string, (event: unknown) => unknown>();
    let where: (() => Promise<unknown>) | undefined;
    await plugin.setup({
      session: { get: ({ sessionID }: { sessionID: string }) => get(sessionID), hook: async (name: string, run: (event: unknown) => unknown) => void hooks.set(name, run) },
      tool: { transform: async (change: (editor: unknown) => void) => change({ add: (tool: (typeof added)[number]) => added.push(tool) }) },
      rpc: { register: async (_: unknown, handlers: { where: () => Promise<unknown> }) => void (where = handlers.where) },
    } as never);
    const step = async () => {
      const event = { sessionID: "ses_root", first: true, messages: [] as StepMessage[] };
      await hooks.get("experimental.step")!(event);
      return event.messages.map((m) => m.description);
    };

    const system: { text: string }[] = [];
    await hooks.get("context")!({ sessionID: "ses_root", model: { providerID: "acme", id: "large" }, tools: { binder_write_plan: {} }, system });
    expect(system[0]!.text).toContain("# Binder");
    expect(await step()).toEqual([]);
    await added.find((t) => t.name === "binder_write_plan")!.execute({ markdown: PLAN }, { sessionID: "ses_root", agent: "build", messageID: "msg_1" });
    expect(deriveCached((await open("ses_root")).binder.events()).revisions[0]!.event.recorded_by.model).toBe("acme/large");
    hooks.get("compaction")!({ sessionID: "ses_root" });
    expect(await step()).toEqual(["Binder status"]);
    expect(await where!()).toMatchObject({ storageDir: join(tmp, "binders") });
    // A session that can't be read doesn't stop the agent.
    sessions.clear();
    expect(await step()).toEqual([]);
  });
});

describe("viewerProblem", () => {
  const here = { host: "a", storageDir: "/b" };
  it("says why the viewer can't show the server's binders", () => {
    expect(viewerProblem(here, here)).toBeUndefined();
    expect(viewerProblem({ ...here, host: "far" }, here)).toContain("far");
    expect(viewerProblem({ ...here, storageDir: "/c" }, here)).toContain("/c");
  });
});
