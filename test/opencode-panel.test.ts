import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { BinderAnswer } from "../gui/api.ts";
import { deriveCached } from "../src/derive.ts";
import { StepMessages } from "../src/opencode/messages.ts";
import { panelHandlers } from "../src/opencode/panel.ts";
import type { PanelHandlers } from "../src/opencode/panel.ts";
import { openOpencodeCall } from "../src/opencode/session.ts";
import type { GetSession, OpencodeSession } from "../src/opencode/session.ts";
import { writePlan } from "../src/plan.ts";
import { readEvents } from "../src/store.ts";
import { newToolEnv } from "../src/tools/context.ts";
import type { ToolEnv } from "../src/tools/context.ts";
import { makeTempDir } from "./helpers.ts";
import { fakeGit } from "./store-helpers.ts";
import { at, ev, writeBinder } from "./tui-helpers.ts";

const PLAN = "# Plan\n\nText\n\n<!--[ step 1 ]-->\n## One\n\n<!--[ step 2 ]-->\n## Two\n";

let tmp: string;
let binders: string;
let env: ToolEnv;
let panel: PanelHandlers;
const sessions: Record<string, Partial<OpencodeSession>> = { ses_root: {}, ses_child: { parentID: "ses_root" }, ses_empty: {} };
const get: GetSession = async (id) => {
  if (!sessions[id]) throw new Error("Session not found");
  return { id, location: { directory: tmp }, time: { created: 0 }, ...sessions[id] };
};
const agentWrites = async (markdown: string) => writePlan((await openOpencodeCall(env, get, "ses_root")).plan, { markdown });
const revisions = () => deriveCached(readEvents(join(binders, "ses_root"))).revisions;
const binder = async (input: Parameters<PanelHandlers["binder"]>[0]) => (await panel.binder(input)) as BinderAnswer;

beforeEach(async () => {
  tmp = makeTempDir();
  binders = join(tmp, "binders");
  env = {
    ...newToolEnv(),
    git: fakeGit(),
    config: () => ({ config: { editor: undefined, enable: "always", openItemsNudge: false, footerStatus: true, storageDir: binders, artifacts: "move", shortcut: false, opencodeShortcut: false, defaultTab: "steps" } }),
  };
  panel = panelHandlers(env, get);
});

describe("binder", () => {
  it("is the session's own, as plain JSON; a subagent sees its root's", async () => {
    await agentWrites(PLAN);
    const answer = await binder({ sessionID: "ses_child" });
    expect(answer).toMatchObject({ rootId: "ses_root", own: true, title: "Plan", tab: "steps", counts: { steps: "0/2" }, hasPlan: true });
    expect(answer.tabs.steps.map((i) => i.title[1]!.text)).toEqual(["1 One", "2 Two"]);
    writeBinder(binders, "ses_empty", [ev("finding", { ...at("09:00"), title: "No severity" })]);
    const other = await binder({ sessionID: "ses_empty" });
    // Strict: OpenCode refuses an answer with `undefined` in it.
    expect(other).toStrictEqual(JSON.parse(JSON.stringify(other)));
  });

  it("says only that nothing changed while the stamp is the same", async () => {
    await agentWrites(PLAN);
    const { stamp } = await binder({ sessionID: "ses_root" });
    expect(await panel.binder({ sessionID: "ses_root", rootId: "ses_root", stamp })).toEqual({ same: true });
    await agentWrites(PLAN.replace("Text", "New text"));
    expect((await binder({ sessionID: "ses_root", rootId: "ses_root", stamp })).stamp).not.toBe(stamp);
  });

  it("is missing in a session without one, also before the folder is there", async () => {
    expect(await panel.binder({ sessionID: "ses_empty" })).toEqual({ missing: true });
    await agentWrites(PLAN);
    expect(await panel.binder({ sessionID: "ses_empty" })).toEqual({ missing: true });
  });

  it("of another session is read-only, and only a folder of the binders can be named", async () => {
    await agentWrites(PLAN);
    writeBinder(binders, ".trash", [ev("note", { ...at("09:00"), title: "Old" })]);
    writeBinder(tmp, "outside", [ev("note", { ...at("09:00"), title: "Secret" })]);
    expect(await panel.binder({ sessionID: "ses_empty", rootId: "ses_root" })).toMatchObject({ own: false });
    for (const rootId of ["../outside", ".", "..", "", ".trash", join(tmp, "outside"), "ses_root/../../outside", "ses_root/"]) {
      expect(await panel.binder({ sessionID: "ses_root", rootId }), rootId).toEqual({ missing: true });
      expect(await panel.binder({ sessionID: "ses_root", rootId, stamp: "" }), rootId).toEqual({ missing: true });
      expect(await panel.preview({ rootId, event: "x", index: 0 }), rootId).toEqual({ error: "The binder has no such artifact." });
    }
  });

  it("answers with the problem when the session can't be read", async () => {
    expect(await panel.binder({ sessionID: "ses_gone" })).toEqual({ error: "Session not found" });
    expect(await panel.savePlan({ sessionID: "ses_gone", text: "x", from: 1 })).toEqual({ error: "Session not found" });
  });
});

it("list marks the session's own binder, and finds binders", async () => {
  await agentWrites(PLAN);
  writeBinder(binders, "ses_other", [ev("plan", { ...at("09:00"), markdown: "# Other", steps: [], reset: [] })]);
  const keys = async (query: string) => ((await panel.list({ sessionID: "ses_child", query })) as { items: { key: string }[] }).items.map((i) => i.key);
  expect(await keys("")).toEqual(["ses_root", "ses_other"]);
  expect(await keys("other")).toEqual(["ses_other"]);
});

describe("preview", () => {
  const artifact = (path: string) => ({ path, sha256: "0", size: 1 });
  const preview = (event: string, index = 0) => panel.preview({ rootId: "ses_a", event, index });

  it("reads an artifact that an event names", async () => {
    const check = ev("verification", { ...at("09:00"), title: "Test", result: "pass", artifacts: [artifact("artifacts/log.txt")] });
    writeBinder(binders, "ses_a", [check]);
    mkdirSync(join(binders, "ses_a", "artifacts"), { recursive: true });
    writeFileSync(join(binders, "ses_a", "artifacts", "log.txt"), "one\ntwo\n");
    expect(await preview(check.id)).toEqual({ lines: ["one", "two"] });
    for (const [event, index] of [[check.id, 1], [check.id, -1], ["x", 0], ["artifacts/log.txt", 0]] as const) expect(await preview(event, index)).toHaveProperty("error");
  });

  it("doesn't leave the binder, by a path or by a link", async () => {
    writeFileSync(join(tmp, "secret"), "secret");
    const event = ev("verification", { ...at("09:00"), title: "Test", result: "pass", artifacts: [artifact("../../secret"), artifact("link"), artifact("gone")] });
    writeBinder(binders, "ses_a", [event]);
    symlinkSync(join(tmp, "secret"), join(binders, "ses_a", "link"));
    for (const index of [0, 1, 2]) expect(await preview(event.id, index)).toEqual({ lines: ["(file missing)"] });
  });
});

describe("savePlan", () => {
  it("saves the user's edit of the root's plan, and the agent hears of it", async () => {
    const messages = new StepMessages();
    messages.next(await openOpencodeCall(env, get, "ses_root"));
    await agentWrites(PLAN);
    const plan = await panel.plan({ sessionID: "ses_child" });
    expect(plan).toEqual({ text: PLAN, revision: 1 });
    expect(await panel.savePlan({ sessionID: "ses_child", text: PLAN.replace("## Two", "## Two, better"), from: 1 })).toEqual({ status: "saved", revision: 2, note: "Saved as revision 2." });
    expect(revisions().at(-1)!.event).toMatchObject({ author: { kind: "human", name: "User" } });
    expect(messages.next(await openOpencodeCall(env, get, "ses_root")).map((m) => m.description)).toEqual(["Plan edited by the user"]);
  });

  it("refuses a plan that changed meanwhile, until the edit names the newest revision", async () => {
    await agentWrites(PLAN);
    await agentWrites(PLAN.replace("Text", "Theirs"));
    const mine = { sessionID: "ses_root", text: PLAN.replace("Text", "Mine") };
    expect(await panel.savePlan({ ...mine, from: 1 })).toMatchObject({ status: "conflict", revision: 2, question: expect.stringContaining("Save yours as revision 3 anyway?") });
    // One more came in while the user was asked.
    await agentWrites(PLAN.replace("Text", "Theirs, again"));
    expect(await panel.savePlan({ ...mine, from: 2 })).toMatchObject({ status: "conflict", revision: 3 });
    expect(revisions()).toHaveLength(3);
    expect(await panel.savePlan({ ...mine, from: 3 })).toMatchObject({ status: "saved", revision: 4 });
    expect(revisions().at(-1)!.markdown).toContain("Mine");
  });

  it("says what is wrong in a document it can't read, and when nothing changed", async () => {
    await agentWrites(PLAN);
    expect(await panel.savePlan({ sessionID: "ses_root", text: PLAN.replace("## Two\n", ""), from: 1 })).toEqual({ status: "invalid", error: "line 8: the step has no title; write it on the line after the marker" });
    expect(await panel.savePlan({ sessionID: "ses_root", text: `${PLAN}\n\n`, from: 1 })).toEqual({ status: "unchanged", revision: 1 });
    expect(revisions()).toHaveLength(1);
  });

  it("needs a plan", async () => {
    expect(await panel.plan({ sessionID: "ses_empty" })).toEqual({ error: "No plan to edit." });
    expect(await panel.savePlan({ sessionID: "ses_empty", text: PLAN, from: 0 })).toEqual({ error: "The binder has no plan." });
  });
});
