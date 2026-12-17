import { join } from "node:path";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { derive } from "../src/derive.ts";
import { SeenRevisions, copyPlan, getPlan, requireStep, setPlan, updateStep } from "../src/plan.ts";
import type { PlanContext } from "../src/plan.ts";
import { binderDir, openBinder, readEvents } from "../src/store.ts";
import { makeTempDir, writeChild } from "./helpers.ts";
import { fakeGit, makeChild, makeRoot } from "./store-helpers.ts";
import type { BoundSession } from "./store-helpers.ts";

let tmp: string;
let storageDir: string;
let sessionsDir: string;
let root: BoundSession;
let seen: SeenRevisions;

beforeEach(() => {
  tmp = makeTempDir();
  storageDir = join(tmp, "binder");
  sessionsDir = join(tmp, "sessions");
  root = makeRoot(tmp);
  seen = new SeenRevisions();
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function ctxOf(session: BoundSession = root, tracker: SeenRevisions = seen): PlanContext {
  const binder = openBinder(session, { storageDir, cwd: join(tmp, "work"), git: fakeGit() });
  return { binder, sessionId: session.sessionId, seen: tracker };
}
const lookup = () => ({ storageDir, sessionsDir });
const steps = (...titles: string[]) => titles.map((title, i) => ({ n: i + 1, title }));
const state = (ctx: PlanContext) => derive(ctx.binder.events());
const statusOf = (ctx: PlanContext) => Object.fromEntries(state(ctx).currentSteps.map((s) => [s.n, s.status]));
const rejection = (revision: number) =>
  `Not saved: the plan changed (revision ${revision}) after you last saw it. If your change still applies, call again and it will be saved.`;

describe("revisions", () => {
  it("the first call needs markdown or steps; the result can't be empty", () => {
    const ctx = ctxOf();
    expect(() => setPlan(ctx, {})).toThrow(/first call needs/);
    expect(() => setPlan(ctx, { markdown: "  ", steps: [] })).toThrow(/first call needs/);
    expect(ctx.binder.exists()).toBe(false);
    setPlan(ctx, { markdown: "# Plan" });
    expect(() => setPlan(ctx, { markdown: "" })).toThrow(/can't be empty/);
    expect(() => setPlan(ctx, { markdown: "", steps: [] })).toThrow(/can't be empty/);
  });

  it("stores full markdown and steps in every revision, in file order as 1, 2, 3", () => {
    const ctx = ctxOf();
    expect(setPlan(ctx, { markdown: "# A", steps: steps("One", "Two") }).text).toBe("Plan saved.");
    setPlan(ctx, { markdown: "# B" });
    setPlan(ctx, { steps: [{ n: 1, title: "One" }] });
    const revisions = state(ctx).revisions;
    expect(revisions.map((r) => r.revision)).toEqual([1, 2, 3]);
    expect(revisions.map((r) => r.markdown)).toEqual(["# A", "# B", "# B"]);
    expect(revisions.map((r) => r.steps.map((s) => s.n))).toEqual([[1, 2], [1, 2], [1]]);
    expect(ctx.binder.events().filter((e) => e.type === "plan")[1]).toMatchObject({ markdown: "# B", steps: [{ n: 1, title: "One" }, { n: 2, title: "Two" }], reset: [] });
  });

  it("a field left out keeps the current one; [] and '' remove", () => {
    const ctx = ctxOf();
    setPlan(ctx, { markdown: "# A", steps: steps("One") });
    setPlan(ctx, { steps: [] });
    expect(getPlan(ctx).data).toEqual({ markdown: "# A", steps: [] });
    setPlan(ctx, { steps: steps("One") });
    setPlan(ctx, { markdown: "" });
    expect(getPlan(ctx).data).toEqual({ markdown: "", steps: [{ n: 1, title: "One", status: "pending" }] });
  });

  it("validates step numbers and titles", () => {
    const ctx = ctxOf();
    expect(() => setPlan(ctx, { steps: [{ n: 1, title: "A" }, { n: 2, title: "B" }, { n: 1, title: "C" }, { n: 2, title: "D" }] })).toThrow(
      "duplicate step numbers: 1, 2. Step numbers must be unique.",
    );
    expect(() => setPlan(ctx, { steps: [{ n: 1, title: "  " }] })).toThrow("step 1: the title is empty");
    expect(() => setPlan(ctx, { steps: [{ n: 1, title: "a\nb" }] })).toThrow(/one line/);
    expect(() => setPlan(ctx, { steps: [{ n: 1.5, title: "a" }] })).toThrow(/whole number/);
    expect(ctx.binder.exists()).toBe(false);
    // numbers can start at 0, in any order, with gaps
    setPlan(ctx, { steps: [{ n: 5, title: "Five" }, { n: 0, title: "Zero" }] });
    expect(getPlan(ctx).data.steps.map((s) => s.n)).toEqual([5, 0]);
  });

  it("the same plan again writes nothing", () => {
    const ctx = ctxOf();
    setPlan(ctx, { markdown: "# A", steps: steps("One", "Two") });
    const before = ctx.binder.events().length;
    const result = setPlan(ctx, { markdown: "# A", steps: steps("One", "Two") });
    expect(result).toEqual({ text: "Plan saved.", data: { reset: [], cleared: [] } });
    expect(setPlan(ctx, {}).text).toBe("Plan saved.");
    expect(ctx.binder.events()).toHaveLength(before);
  });

  it("a status continues for the same number and title, also when only case or whitespace changes", () => {
    const ctx = ctxOf();
    setPlan(ctx, { steps: steps("Store and tools", "Copy plan") });
    updateStep(ctx, { step: 1, action: "resolve" });
    const result = setPlan(ctx, { steps: [{ n: 1, title: "  STORE   and\ttools " }, { n: 2, title: "Copy plan" }] });
    expect(result).toEqual({ text: "Plan saved.", data: { reset: [], cleared: [] } });
    expect(statusOf(ctx)).toEqual({ 1: "done", 2: "pending" });
    expect(state(ctx).currentSteps[0]!.title).toBe("STORE   and\ttools");
    expect(state(ctx).earlierSteps).toEqual([]);
  });

  it("a changed title resets the step, names it, and its earlier events stay with the old step", () => {
    const ctx = ctxOf();
    setPlan(ctx, { steps: steps("Store", "Copy by file path", "Tools") });
    updateStep(ctx, { step: 1, action: "resolve" });
    updateStep(ctx, { step: 2, action: "start" });
    updateStep(ctx, { step: 3, action: "resolve" });
    const finding = ctx.binder.append({ type: "finding", title: "F", step: 2 }).event;
    const result = setPlan(ctx, { steps: [{ n: 1, title: "Store" }, { n: 2, title: "Copy by session id" }, { n: 3, title: "Tools" }] });
    expect(result.text).toBe(
      "Plan saved. Step 2 was reset to pending because its title changed. If a step kept its meaning, restore its status with binder_update_step.",
    );
    expect(result.data).toEqual({ reset: [2], cleared: [] });
    expect(statusOf(ctx)).toEqual({ 1: "done", 2: "pending", 3: "done" });
    const d = state(ctx);
    expect(d.earlierSteps).toHaveLength(1);
    expect(d.earlierSteps[0]).toMatchObject({ n: 2, title: "Copy by file path", status: "in_progress", endedBy: 2, endReason: "reset" });
    expect(d.earlierSteps[0]!.history.map((e) => e.id)).toContain(finding.id);
    expect(d.currentSteps[1]!.history).toEqual([]);
    expect(d.currentSteps[1]).toMatchObject({ title: "Copy by session id", startedBy: 2 });
    // reset is stored on the revision
    expect(d.revisions[1]!.reset).toEqual([2]);
  });

  it("names several reset steps", () => {
    const ctx = ctxOf();
    setPlan(ctx, { steps: steps("A", "B", "C") });
    const result = setPlan(ctx, { steps: steps("A2", "B2", "C2") });
    expect(result.text).toBe(
      "Plan saved. Steps 1, 2 and 3 were reset to pending because their titles changed. If a step kept its meaning, restore its status with binder_update_step.",
    );
    expect(setPlan(ctx, { steps: [{ n: 1, title: "A3" }, { n: 2, title: "B2" }, { n: 3, title: "C3" }] }).text).toContain("Steps 1 and 3 were reset");
  });

  it("a number removed and added again starts fresh", () => {
    const ctx = ctxOf();
    setPlan(ctx, { steps: steps("One", "Two") });
    updateStep(ctx, { step: 2, action: "resolve" });
    setPlan(ctx, { steps: steps("One") });
    expect(state(ctx).earlierSteps[0]).toMatchObject({ n: 2, status: "done", endReason: "removed" });
    const result = setPlan(ctx, { steps: steps("One", "Two") });
    expect(result.data.reset).toEqual([]);
    expect(statusOf(ctx)).toEqual({ 1: "pending", 2: "pending" });
    expect(state(ctx).currentSteps[1]!.startedBy).toBe(3);
  });

  it("a revision writes no step updates", () => {
    const ctx = ctxOf();
    setPlan(ctx, { steps: steps("One", "Two") });
    setPlan(ctx, { steps: steps("Uno", "Two", "Three") });
    expect(ctx.binder.events().filter((e) => e.type === "update")).toEqual([]);
  });

  it("a changed description does not reset; a step sent without one loses it and is named", () => {
    const ctx = ctxOf();
    setPlan(ctx, {
      steps: [{ n: 1, title: "One", description: "d1" }, { n: 2, title: "Two", description: "d2" }, { n: 3, title: "Three", description: "d3" }],
    });
    updateStep(ctx, { step: 1, action: "resolve" });
    const first = setPlan(ctx, {
      steps: [{ n: 1, title: "One", description: "changed" }, { n: 2, title: "Two" }, { n: 3, title: "Three" }],
    });
    expect(first.text).toBe("Plan saved. Descriptions removed from steps 2 and 3.");
    expect(first.data).toEqual({ reset: [], cleared: [2, 3] });
    expect(statusOf(ctx)[1]).toBe("done");
    expect(state(ctx).revisions[1]!.changes).toEqual([
      { kind: "description", n: 1, title: "One" },
      { kind: "description", n: 2, title: "Two" },
      { kind: "description", n: 3, title: "Three" },
    ]);
    expect(getPlan(ctx).data.steps.map((s) => s.description)).toEqual(["changed", undefined, undefined]);
    // one cleared, and combined with a reset
    setPlan(ctx, { steps: [{ n: 1, title: "One", description: "x" }, { n: 2, title: "Two" }, { n: 3, title: "Three" }] });
    const both = setPlan(ctx, { steps: [{ n: 1, title: "Uno" }, { n: 2, title: "Two" }, { n: 3, title: "Three" }] });
    expect(both.text).toBe(
      "Plan saved. Step 1 was reset to pending because its title changed. If a step kept its meaning, restore its status with binder_update_step. Description removed from step 1.",
    );
  });
});

describe("update step", () => {
  it("errors: no plan, step not in the plan, missing note", () => {
    const ctx = ctxOf();
    expect(() => updateStep(ctx, { step: 1, action: "start" })).toThrow("no plan yet: call binder_set_plan first");
    setPlan(ctx, { markdown: "# only text" });
    expect(() => updateStep(ctx, { step: 1, action: "start" })).toThrow("step 1 is not in the plan (no steps)");
    setPlan(ctx, { steps: steps("a", "b", "c", "d", "e") });
    expect(() => updateStep(ctx, { step: 7, action: "start" })).toThrow("step 7 is not in the plan (steps: 1–5)");
    setPlan(ctx, { steps: [{ n: 1, title: "a" }, { n: 2, title: "b" }, { n: 4, title: "d" }] });
    expect(() => updateStep(ctx, { step: 3, action: "start" })).toThrow("step 3 is not in the plan (steps: 1–2, 4)");
    expect(() => updateStep(ctx, { step: 1, action: "block" })).toThrow(/note is needed to block/);
    expect(() => updateStep(ctx, { step: 1, action: "cancel", note: " " })).toThrow(/note is needed to cancel/);
    expect(() => updateStep(ctx, { step: 1, action: "reply", note: "x" })).toThrow(/one of/);
    expect(ctx.binder.events().filter((e) => e.type === "update")).toEqual([]);
  });

  it("every action sets the step state; the latest update wins and keeps its note and commit", () => {
    const ctx = ctxOf();
    setPlan(ctx, { steps: steps("a") });
    const flow: [string, string][] = [["start", "in_progress"], ["resolve", "done"], ["block", "blocked"], ["cancel", "cancelled"], ["reopen", "pending"]];
    for (const [action, expected] of flow) {
      expect(updateStep(ctx, { step: 1, action, note: "why", commit: "abc1234" }).text).toBe("Saved.");
      expect(statusOf(ctx)[1]).toBe(expected);
    }
    expect(state(ctx).currentSteps[0]!.statusUpdate).toMatchObject({ action: "reopen", note: "why", commit: "abc1234" });
  });
});

describe("plan changes made elsewhere", () => {
  let childSession: BoundSession;
  let seenB: SeenRevisions;
  let a: PlanContext;
  let b: PlanContext;

  beforeEach(() => {
    childSession = makeChild(root, "child-session-1");
    seenB = new SeenRevisions();
    a = ctxOf(root, seen);
    b = ctxOf(childSession, seenB);
    setPlan(a, { steps: steps("One", "Two", "Three") });
    seen.set(a.sessionId, 1);
    seenB.markCurrent(b.sessionId, b.binder.events());
  });

  it("starts at the current revision, 0 without a plan", () => {
    const s = new SeenRevisions();
    expect(s.markCurrent("x", [])).toBe(0);
    expect(s.markCurrent("y", a.binder.events())).toBe(1);
    expect(s.get("never")).toBeUndefined();
  });

  it("rejects a write naming a step added or reset after the session last saw the plan, once, then saves it", () => {
    setPlan(a, { steps: [{ n: 1, title: "One" }, { n: 2, title: "Two renamed" }, { n: 3, title: "Three" }, { n: 4, title: "Four" }] });
    expect(() => updateStep(b, { step: 4, action: "start" })).toThrow(rejection(2));
    expect(statusOf(b)[4]).toBe("pending");
    updateStep(b, { step: 4, action: "start" }); // same call: saved
    expect(statusOf(b)[4]).toBe("in_progress");

    // the rejection moved last seen to the current revision, so a changed call is saved too
    setPlan(a, { steps: [{ n: 1, title: "One" }, { n: 2, title: "Two renamed again" }, { n: 3, title: "Three" }, { n: 4, title: "Four" }] });
    expect(() => updateStep(b, { step: 2, action: "start" })).toThrow(rejection(3));
    updateStep(b, { step: 3, action: "resolve" });
    expect(statusOf(b)[3]).toBe("done");
  });

  it("also guards `step` on findings, verifications and deviations (requireStep)", () => {
    setPlan(a, { steps: [...steps("One", "Two", "Three"), { n: 4, title: "Four" }] });
    expect(() => requireStep(b, 4)).toThrow(rejection(2));
    expect(requireStep(b, 4).n).toBe(4);
    expect(() => requireStep(b, 9)).toThrow("step 9 is not in the plan (steps: 1–4)");
  });

  it("a continued step is saved at once", () => {
    setPlan(a, { markdown: "# new text", steps: [...steps("One", "Two", "Three"), { n: 4, title: "Four" }] });
    updateStep(b, { step: 1, action: "resolve" });
    expect(statusOf(b)[1]).toBe("done");
  });

  it("a removed step gets the normal not-in-plan error", () => {
    setPlan(a, { steps: steps("One", "Two") });
    expect(() => updateStep(b, { step: 3, action: "start" })).toThrow("step 3 is not in the plan (steps: 1–2)");
  });

  const rename = (ctx: PlanContext, n: number, title: string) =>
    setPlan(ctx, { steps: getPlan(ctx).data.steps.map((s) => ({ n: s.n, title: s.n === n ? title : s.title })) });

  it("each read, message and plan write moves the last seen revision", () => {
    // get_plan
    rename(a, 1, "One v2");
    expect(() => updateStep(b, { step: 1, action: "start" })).toThrow(rejection(2));
    seenB.set(b.sessionId, 1);
    getPlan(b);
    updateStep(b, { step: 1, action: "start" });
    // status and the binder-status / binder-plan-edited messages: markCurrent
    rename(a, 1, "One v3");
    seenB.markCurrent(b.sessionId, b.binder.events());
    updateStep(b, { step: 1, action: "resolve" });
    // set_plan by the session itself: rejected once while stale, then its own revision is seen
    rename(a, 2, "Two v2");
    expect(() => setPlan(b, { markdown: "# b" })).toThrow(rejection(4));
    rename(b, 2, "Two v3");
    updateStep(b, { step: 2, action: "start" });
    expect(statusOf(b)).toMatchObject({ 1: "done", 2: "in_progress" });
  });

  it("a stale binder_set_plan is rejected once, then stored on top of the current revision", () => {
    setPlan(a, { steps: steps("One", "Two", "Three", "Four") });
    expect(() => setPlan(b, { markdown: "# mine" })).toThrow(rejection(2));
    expect(state(b).revisions).toHaveLength(2);
    setPlan(b, { markdown: "# mine" });
    const d = state(b);
    expect(d.revisions).toHaveLength(3);
    expect(d.revisions[2]).toMatchObject({ markdown: "# mine" });
    expect(d.revisions[2]!.steps).toHaveLength(4);
    // the first writer is now the stale one
    expect(() => setPlan(a, { markdown: "# a again" })).toThrow(rejection(3));
  });

  it("a session that was never started is not checked", () => {
    const stranger = ctxOf(childSession, new SeenRevisions());
    setPlan(a, { steps: steps("One", "Two", "Three", "Four") });
    updateStep(stranger, { step: 4, action: "start" });
    setPlan(stranger, { markdown: "# x" });
  });
});

describe("copy plan", () => {
  let source: PlanContext;
  let sourceRoot: BoundSession;
  let sourceChild: { id: string; file: string };

  beforeEach(() => {
    sourceRoot = makeRoot(tmp, "source-root-1");
    sourceChild = writeChild({ id: sourceRoot.sessionId, file: sourceRoot.sessionFile }, "source-child-7");
    source = ctxOf(sourceRoot);
    setPlan(source, {
      markdown: "# Source plan",
      steps: [{ n: 1, title: "Store and tools", description: "first" }, { n: 2, title: "Copy plan" }, { n: 3, title: "Context" }, { n: 4, title: "Viewer" }, { n: 5, title: "Docs" }],
    });
    updateStep(source, { step: 1, action: "resolve", note: "ok", commit: "abc1234" });
    updateStep(source, { step: 2, action: "start" });
    updateStep(source, { step: 4, action: "block", note: "waits" });
    updateStep(source, { step: 5, action: "cancel", note: "no" });
    source.binder.append({ type: "finding", title: "F", step: 1 });
  });

  const target = () => ctxOf(root, new SeenRevisions());
  const sourceFile = () => binderDir(storageDir, "source-root-1");

  it("copies the current revision into a clean binder, with statuses as updates", () => {
    const ctx = target();
    const sourceBefore = readEvents(sourceFile()).length;
    const result = copyPlan(ctx, { session_id: "source-root-1" }, lookup());
    expect(result.text).toBe(
      ["1 Store and tools · done", "2 Copy plan · in progress", "3 Context · pending", "4 Viewer · blocked", "5 Docs · cancelled"].join("\n"),
    );
    expect(result.data.steps).toEqual([
      { n: 1, title: "Store and tools", status: "done" },
      { n: 2, title: "Copy plan", status: "in_progress" },
      { n: 3, title: "Context", status: "pending" },
      { n: 4, title: "Viewer", status: "blocked" },
      { n: 5, title: "Docs", status: "cancelled" },
    ]);
    const events = ctx.binder.events();
    const plan = events.find((e) => e.type === "plan")!;
    const sourcePlan = readEvents(sourceFile()).find((e) => e.type === "plan")!;
    expect(plan).toMatchObject({ markdown: "# Source plan", reset: [], copied_from: { root_session: "source-root-1", id: sourcePlan.id } });
    expect(plan.steps).toEqual(sourcePlan.steps);
    expect(events.filter((e) => e.type === "meta" && e.key === "copied_from")).toMatchObject([{ value: "source-root-1" }]);
    const updates = events.filter((e) => e.type === "update");
    expect(updates.map((u) => [u.step, u.action, u.note])).toEqual([
      [1, "resolve", "Copied from source-root-1: ok"],
      [2, "start", "Copied from source-root-1"],
      [4, "block", "Copied from source-root-1: waits"],
      [5, "cancel", "Copied from source-root-1: no"],
    ]);
    expect(updates.map((u) => u.commit)).toEqual(["abc1234", undefined, undefined, undefined]);
    expect(events.some((e) => e.type === "finding")).toBe(false);
    // the plan comes first in file order, so the updates belong to the copied steps
    expect(statusOf(ctx)).toEqual({ 1: "done", 2: "in_progress", 3: "pending", 4: "blocked", 5: "cancelled" });
    expect(readEvents(sourceFile())).toHaveLength(sourceBefore);
    expect(ctx.seen.get(ctx.sessionId)).toBe(1);
  });

  it("finds the source by child session id and by prefix", () => {
    expect(copyPlan(target(), { session_id: "source-child-7" }, lookup()).data.steps).toHaveLength(5);
    expect(copyPlan(target(), { session_id: "source-r" }, lookup()).data.steps).toHaveLength(5);
    expect(copyPlan(target(), { session_id: "source-c" }, lookup()).data.steps).toHaveLength(5);
  });

  it("resets every step number the current plan also has, whatever the title", () => {
    const ctx = target();
    setPlan(ctx, { steps: [{ n: 1, title: "store and TOOLS" }, { n: 2, title: "Something else" }, { n: 9, title: "Mine" }] });
    updateStep(ctx, { step: 1, action: "resolve" });
    updateStep(ctx, { step: 9, action: "resolve" });
    copyPlan(ctx, { session_id: "source-root-1" }, lookup());
    const d = state(ctx);
    expect(d.revisions[1]!.reset).toEqual([1, 2]);
    expect(d.revisions[1]!.copiedFrom!.root_session).toBe("source-root-1");
    expect(d.currentSteps.map((s) => s.n)).toEqual([1, 2, 3, 4, 5]);
    expect(d.earlierSteps.map((s) => [s.n, s.endReason])).toEqual([[1, "reset"], [2, "reset"], [9, "removed"]]);
    expect(statusOf(ctx)).toEqual({ 1: "done", 2: "in_progress", 3: "pending", 4: "blocked", 5: "cancelled" });
  });

  it("errors: unknown, ambiguous, no binder, no plan, own binder", () => {
    expect(() => copyPlan(target(), { session_id: "nope" }, lookup())).toThrow(/unknown session "nope"/);
    expect(() => copyPlan(target(), { session_id: "  " }, lookup())).toThrow(/empty/);
    makeRoot(tmp, "source-root-2");
    expect(() => copyPlan(target(), { session_id: "source-root-" }, lookup())).toThrow(/matches several sessions \(source-root-1, source-root-2\)/);
    // a session that exists but has no binder
    expect(() => copyPlan(target(), { session_id: "source-root-2" }, lookup())).toThrow("session source-root-2 has no binder");
    // a binder without a plan
    const noPlan = ctxOf(makeRoot(tmp, "source-root-3"));
    noPlan.binder.append({ type: "note", title: "just a note" });
    expect(() => copyPlan(target(), { session_id: "source-root-3" }, lookup())).toThrow("binder source-root-3 has no plan to copy");
    // the current binder itself, by root id and by the id of its child
    const ctx = target();
    setPlan(ctx, { markdown: "# mine" });
    expect(() => copyPlan(ctx, { session_id: root.rootId }, lookup())).toThrow(/own binder/);
    writeChild({ id: root.sessionId, file: root.sessionFile }, "my-child-1");
    expect(() => copyPlan(ctx, { session_id: "my-child-1" }, lookup())).toThrow(/own binder/);
    expect(state(ctx).revisions).toHaveLength(1);
  });

  it("a plan with no steps copies its text", () => {
    const text = ctxOf(makeRoot(tmp, "text-only-1"));
    setPlan(text, { markdown: "# just text" });
    const ctx = target();
    expect(copyPlan(ctx, { session_id: "text-only" }, lookup())).toEqual({ text: "Plan copied. It has no steps.", data: { steps: [] } });
    expect(getPlan(ctx).data.markdown).toBe("# just text");
  });
});

describe("get plan", () => {
  it("returns markdown and steps with status, and errors without a plan", () => {
    const ctx = ctxOf();
    expect(() => getPlan(ctx)).toThrow("no plan yet: call binder_set_plan first");
    setPlan(ctx, { markdown: "# P", steps: [{ n: 1, title: "One", description: "scope" }, { n: 2, title: "Two" }] });
    updateStep(ctx, { step: 1, action: "start" });
    const result = getPlan(ctx);
    expect(result.data).toEqual({
      markdown: "# P",
      steps: [{ n: 1, title: "One", description: "scope", status: "in_progress" }, { n: 2, title: "Two", status: "pending" }],
    });
    expect(result.text).toBe("# P\n\n1 One · in progress\n   scope\n2 Two · pending");
  });
});
