import { describe, expect, it } from "vitest";
import { derive, latestMeta, lookupFinding } from "../src/derive.ts";
import type { BinderEvent } from "../src/store.ts";

let counter = 0;
/** An event with just what derive reads. `id` can be given, to test file order against id order. */
function ev(type: string, fields: Record<string, unknown> = {}): BinderEvent {
  counter++;
  return {
    id: `x_${String(counter).padStart(4, "0")}`,
    type,
    ts: "2026-12-15T10:00:00.000Z",
    session: "s1",
    recorded_by: { name: "main", model: null },
    author: { kind: "agent", name: "main" },
    ...fields,
  };
}
const update = (about: string, action: string, fields: Record<string, unknown> = {}) => ev("update", { about, action, ...fields });

describe("finding state", () => {
  const cases: [string, string[], string][] = [
    ["starts open", [], "open"],
    ["block", ["block"], "blocked"],
    ["resolve", ["resolve"], "resolved"],
    ["cancel", ["cancel"], "cancelled"],
    ["reopen after resolve", ["resolve", "reopen"], "open"],
    ["reopen after cancel", ["cancel", "reopen"], "open"],
    ["block then resolve", ["block", "resolve"], "resolved"],
    ["reply changes nothing", ["resolve", "reply"], "resolved"],
    ["reply on open", ["reply"], "open"],
    ["start is not a finding action", ["resolve", "start"], "resolved"],
  ];
  for (const [name, actions, expected] of cases) {
    it(name, () => {
      const finding = ev("finding", { title: "F" });
      const d = derive([finding, ...actions.map((a) => update(finding.id, a, { note: "n" }))]);
      expect(d.findings).toHaveLength(1);
      expect(d.findings[0]!.state).toBe(expected);
      expect(d.findings[0]!.updates.map((u) => u.action)).toEqual(actions);
    });
  }

  it("keeps the update thread with notes, commit and author", () => {
    const finding = ev("finding", { title: "F" });
    const d = derive([
      finding,
      update(finding.id, "reply", { note: "why?", author: { kind: "human", name: "User" } }),
      update(finding.id, "resolve", { note: "done", commit: "abc1234" }),
    ]);
    const [reply, resolve] = d.findings[0]!.updates;
    expect(reply).toMatchObject({ action: "reply", note: "why?", author: { kind: "human", name: "User" } });
    expect(resolve).toMatchObject({ action: "resolve", note: "done", commit: "abc1234" });
  });
});

describe("verification state", () => {
  it("is its result until cancelled", () => {
    const pass = ev("verification", { title: "t", result: "pass" });
    const fail = ev("verification", { title: "t", result: "fail" });
    const blocked = ev("verification", { title: "t", result: "blocked" });
    const d = derive([pass, fail, blocked, update(fail.id, "cancel", { note: "wrong" })]);
    expect(d.verifications.map((v) => v.state)).toEqual(["pass", "cancelled", "blocked"]);
  });
  it("ignores actions it does not have", () => {
    const v = ev("verification", { title: "t", result: "pass" });
    expect(derive([v, update(v.id, "resolve")]).verifications[0]!.state).toBe("pass");
  });
});

describe("record state", () => {
  for (const type of ["requirement", "decision", "note", "report", "deviation"]) {
    it(`${type}: active, then cancelled`, () => {
      const r = ev(type, { title: "R" });
      expect(derive([r]).records[0]).toMatchObject({ type, state: "active" });
      expect(derive([r, update(r.id, "cancel", { note: "n" })]).records[0]!.state).toBe("cancelled");
    });
  }
  it("a newer record with replaces makes the old one replaced", () => {
    const old = ev("decision", { title: "old" });
    const fresh = ev("decision", { title: "new", replaces: old.id });
    const d = derive([old, fresh]);
    expect(d.records.map((r) => [r.state, r.replacedBy])).toEqual([["replaced", fresh.id], ["active", undefined]]);
  });
  it("cancel after replaced: the latest in file order wins", () => {
    const old = ev("note", { title: "old" });
    const fresh = ev("note", { title: "new", replaces: old.id });
    const cancel = update(old.id, "cancel", { note: "n" });
    expect(derive([old, fresh, cancel]).records[0]!.state).toBe("cancelled");
    expect(derive([old, cancel, fresh]).records[0]!.state).toBe("replaced");
  });
  it("replaces pointing at a non-record is ignored", () => {
    const f = ev("finding", { title: "F" });
    const r = ev("note", { title: "N", replaces: f.id });
    expect(derive([f, r]).findings[0]!.state).toBe("open");
  });
});

describe("file order", () => {
  it("the latest state-changing update in the file wins, also with a smaller id", () => {
    const finding = ev("finding", { title: "F" });
    const first = update(finding.id, "resolve");
    const second = update(finding.id, "reopen");
    // Same events, the later-written line has the smaller id.
    expect(first.id < second.id).toBe(true);
    expect(derive([finding, first, second]).findings[0]!.state).toBe("open");
    expect(derive([finding, second, first]).findings[0]!.state).toBe("resolved");
  });
  it("meta: the latest line per key wins, whatever the ids", () => {
    const a = ev("meta", { key: "title", value: "A" });
    const b = ev("meta", { key: "title", value: "B" });
    const pr = ev("meta", { key: "pr", value: "https://example.com/pull/1" });
    expect(latestMeta(derive([a, b, pr]), "title")?.value).toBe("B");
    expect(latestMeta(derive([b, a, pr]), "title")?.value).toBe("A");
    expect(latestMeta(derive([a, b, pr]), "pr")?.value).toBe("https://example.com/pull/1");
    expect(latestMeta(derive([a]), "branch")).toBeUndefined();
  });
  it("keeps every meta event per key", () => {
    const s1 = ev("meta", { key: "session", value: "/a" });
    const s2 = ev("meta", { key: "session", value: "/b" });
    expect(derive([s1, s2]).meta.get("session")).toEqual([s1, s2]);
  });
});

describe("finding versions", () => {
  const key = { source: "github", external_id: "c-1" };

  it("same source + external_id is one finding; a different body adds a version marked edited", () => {
    const v1 = ev("finding", { ...key, title: "T", body: "first" });
    const v2 = ev("finding", { ...key, title: "T", body: "second" });
    const d = derive([v1, v2]);
    expect(d.findings).toHaveLength(1);
    const f = d.findings[0]!;
    expect(f.id).toBe(v1.id);
    expect(f.versions).toEqual([v1, v2]);
    expect(f.latest).toBe(v2);
    expect(f.edited).toBe(true);
    expect(d.byId.get(v2.id)).toBe(f);
  });
  it("a single version is not edited", () => {
    expect(derive([ev("finding", { ...key, body: "x" })]).findings[0]!.edited).toBe(false);
  });
  it("the pair needs both fields; findings without it stay separate", () => {
    const d = derive([ev("finding", { source: "github", body: "a" }), ev("finding", { source: "github", body: "a" }), ev("finding", { body: "a" })]);
    expect(d.findings).toHaveLength(3);
  });
  it("the same external_id under another source is another finding", () => {
    const d = derive([ev("finding", { source: "github", external_id: "1" }), ev("finding", { source: "slack", external_id: "1" })]);
    expect(d.findings).toHaveLength(2);
  });
  it("updates about any version id reach the one finding", () => {
    const v1 = ev("finding", { ...key, body: "a" });
    const v2 = ev("finding", { ...key, body: "b" });
    const d = derive([v1, v2, update(v1.id, "reply", { note: "1" }), update(v2.id, "resolve", { note: "2" })]);
    expect(d.findings[0]!.state).toBe("resolved");
    expect(d.findings[0]!.updates).toHaveLength(2);
  });

  describe("lookupFinding", () => {
    const v1 = ev("finding", { ...key, title: "T", body: "first" });
    it("returns the existing finding: same body", () => {
      const hit = lookupFinding(derive([v1]), { ...key, body: "first" });
      expect(hit?.finding.id).toBe(v1.id);
      expect(hit?.outcome).toBe("same");
    });
    it("a differing body is an edit", () => {
      expect(lookupFinding(derive([v1]), { ...key, body: "changed" })?.outcome).toBe("edited");
    });
    it("compares with the newest version, and returns the first id", () => {
      const v2 = ev("finding", { ...key, body: "changed" });
      const hit = lookupFinding(derive([v1, v2]), { ...key, body: "changed" });
      expect(hit).toMatchObject({ outcome: "same", finding: { id: v1.id } });
    });
    it("a missing body equals an empty one", () => {
      const noBody = ev("finding", { ...key, title: "T" });
      expect(lookupFinding(derive([noBody]), { ...key })?.outcome).toBe("same");
    });
    it("unknown pair, or no pair: nothing", () => {
      expect(lookupFinding(derive([v1]), { source: "github", external_id: "other" })).toBeUndefined();
      expect(lookupFinding(derive([v1]), { source: "github" })).toBeUndefined();
      expect(lookupFinding(derive([v1]), {})).toBeUndefined();
    });
  });
});

describe("plans, step updates and orphans", () => {
  it("collects plans, step updates and orphan updates", () => {
    const p1 = ev("plan", { markdown: "a", steps: [] });
    const p2 = ev("plan", { markdown: "b", steps: [] });
    const step = ev("update", { step: 1, action: "start" });
    const orphan = update("fnd_missing", "resolve");
    const d = derive([p1, step, p2, orphan]);
    expect(d.revisions.map((r) => r.event)).toEqual([p1, p2]);
    expect(d.stepUpdates.map((u) => u.event)).toEqual([step]);
    expect(d.orphanUpdates.map((u) => u.event)).toEqual([orphan]);
    expect(d.findings).toHaveLength(0);
  });
});

describe("step state", () => {
  const plan = (steps: [number, string, string?][], extra: Record<string, unknown> = {}) =>
    ev("plan", { markdown: "", steps: steps.map(([n, title, description]) => ({ n, title, ...(description ? { description } : {}) })), reset: [], ...extra });
  const stepUpdate = (step: number, action: string, fields: Record<string, unknown> = {}) => ev("update", { step, action, ...fields });

  const statuses = (d: ReturnType<typeof derive>) => d.currentSteps.map((s) => [s.n, s.status]);

  it("starts pending; every action sets the state", () => {
    const p = plan([[1, "One"]]);
    expect(statuses(derive([p]))).toEqual([[1, "pending"]]);
    const cases: [string, string][] = [["start", "in_progress"], ["resolve", "done"], ["block", "blocked"], ["cancel", "cancelled"], ["reopen", "pending"]];
    for (const [action, state] of cases) expect(statuses(derive([p, stepUpdate(1, action, { note: "n" })]))).toEqual([[1, state]]);
    expect(statuses(derive([p, stepUpdate(1, "resolve"), stepUpdate(1, "reply")]))).toEqual([[1, "done"]]);
  });

  it("file order wins: a later line with a smaller id", () => {
    const p = plan([[1, "One"]]);
    const first = stepUpdate(1, "resolve");
    const second = stepUpdate(1, "reopen");
    expect(first.id < second.id).toBe(true);
    expect(statuses(derive([p, first, second]))).toEqual([[1, "pending"]]);
    expect(statuses(derive([p, second, first]))).toEqual([[1, "done"]]);
  });

  it("current steps are in plan order, with the latest revision's title and description", () => {
    const d = derive([plan([[3, "C"], [1, "A", "d"]]), plan([[3, "C"], [1, "a", "d2"], [2, "B"]])]);
    expect(d.currentSteps.map((s) => [s.n, s.title, s.description])).toEqual([[3, "C", undefined], [1, "a", "d2"], [2, "B", undefined]]);
    expect(d.revisions.map((r) => r.changes)).toEqual([
      [{ kind: "added", n: 3, title: "C" }, { kind: "added", n: 1, title: "A" }],
      [{ kind: "description", n: 1, title: "a" }, { kind: "added", n: 2, title: "B" }],
    ]);
  });

  it("a step's history spans revisions while it continues, and ends at a reset", () => {
    const p1 = plan([[1, "One"], [2, "Two"]]);
    const f1 = ev("finding", { title: "F1", step: 2 });
    const u1 = stepUpdate(2, "start");
    const p2 = plan([[1, "One"], [2, "Two", "now with text"]]);
    const v1 = ev("verification", { title: "v", result: "pass", step: 2 });
    const p3 = plan([[1, "One"], [2, "Two b"]], { reset: [2] });
    const f2 = ev("finding", { title: "F2", step: 2 });
    const d = derive([p1, f1, u1, p2, v1, p3, f2]);
    const [now] = d.currentSteps.filter((s) => s.n === 2);
    const [old] = d.earlierSteps;
    expect(old).toMatchObject({ n: 2, title: "Two", status: "in_progress", startedBy: 1, endedBy: 3, endReason: "reset" });
    expect(old!.history).toEqual([f1, u1, v1]);
    expect(now).toMatchObject({ title: "Two b", status: "pending", startedBy: 3 });
    expect(now!.history).toEqual([f2]);
    expect(d.steps).toHaveLength(3);
  });

  it("a removed step moves to earlier steps with its history; the same number added again is new", () => {
    const p1 = plan([[1, "One"], [2, "Two"]]);
    const done = stepUpdate(2, "resolve");
    const p2 = plan([[1, "One"]]);
    const p3 = plan([[1, "One"], [2, "Two"]]);
    const d = derive([p1, done, p2, p3]);
    expect(d.earlierSteps).toHaveLength(1);
    expect(d.earlierSteps[0]).toMatchObject({ n: 2, status: "done", endedBy: 2, endReason: "removed" });
    expect(d.currentSteps[1]).toMatchObject({ n: 2, status: "pending", startedBy: 3 });
    expect(d.revisions[1]!.changes).toEqual([{ kind: "removed", n: 2, title: "Two" }]);
  });

  it("a stored reset applies only to a step the revision has", () => {
    const d = derive([plan([[1, "One"]]), plan([[1, "One"], [2, "Two"]], { reset: [2, 7] })]);
    expect(d.currentSteps.map((s) => s.startedBy)).toEqual([1, 2]);
    expect(d.earlierSteps).toEqual([]);
  });

  it("findings with versions, and events about items, are not step history twice", () => {
    const p = plan([[1, "One"]]);
    const v1 = ev("finding", { source: "gh", external_id: "1", body: "a", step: 1 });
    const v2 = ev("finding", { source: "gh", external_id: "1", body: "b", step: 1 });
    const itemUpdate = update(v1.id, "resolve");
    expect(derive([p, v1, v2, itemUpdate]).currentSteps[0]!.history).toEqual([v1]);
  });

  it("the latest verification that is not cancelled is shown with the step", () => {
    const p = plan([[1, "One"], [2, "Two"]]);
    const fail = ev("verification", { title: "t", result: "fail", step: 1 });
    const pass = ev("verification", { title: "t", result: "pass", step: 1 });
    const other = ev("verification", { title: "t", result: "pass", step: 2 });
    const cancelPass = update(pass.id, "cancel", { note: "wrong" });
    expect(derive([p, fail, pass, other]).currentSteps[0]!.verification?.id).toBe(pass.id);
    expect(derive([p, fail, pass, other, cancelPass]).currentSteps[0]!.verification?.id).toBe(fail.id);
    expect(derive([p, fail, pass, other]).currentSteps[1]!.verification?.id).toBe(other.id);
    expect(derive([p, fail, update(fail.id, "cancel", { note: "x" })]).currentSteps[0]!.verification).toBeUndefined();
  });

  it("a write naming a step that is not in the plan is kept out of every step", () => {
    const p = plan([[1, "One"]]);
    const d = derive([p, ev("finding", { title: "F", step: 9 }), stepUpdate(9, "resolve")]);
    expect(d.currentSteps[0]!.history).toEqual([]);
    expect(d.stepUpdates).toHaveLength(1);
  });
});

describe("deviations from the plan", () => {
  const plan = (steps: [number, string][], extra: Record<string, unknown> = {}) =>
    ev("plan", { markdown: "", steps: steps.map(([n, title]) => ({ n, title })), reset: [], ...extra });

  it("a revision before any step left pending is not a deviation", () => {
    const d = derive([plan([[1, "One"]]), plan([[1, "One"], [2, "Two"]]), ev("update", { step: 1, action: "reopen" }), plan([[1, "One"]])]);
    expect(d.deviations).toEqual([]);
  });

  it("revisions written after a step left pending, with their step changes", () => {
    const p1 = plan([[1, "One"], [2, "Two"]]);
    const start = ev("update", { step: 1, action: "start" });
    const p2 = plan([[1, "One"], [2, "Two"], [3, "Three"]]);
    const p3 = plan([[1, "Uno"], [3, "Three"]], { reset: [1] });
    const d = derive([p1, start, p2, p3]);
    expect(d.deviations.map((x) => x.kind)).toEqual(["revision", "revision"]);
    const [r2, r3] = d.deviations;
    expect(r2).toMatchObject({ kind: "revision", revision: { revision: 2, changes: [{ kind: "added", n: 3, title: "Three" }] } });
    expect(r3).toMatchObject({ kind: "revision", revision: { revision: 3 } });
    expect((r3!.kind === "revision" ? r3!.revision : undefined)!.changes.map((c) => `${c.kind}${c.n}`)).toEqual(["reset1", "removed2"]);
  });

  it("cancelled steps with their note, and active deviation records, in file order", () => {
    const p1 = plan([[1, "One"], [2, "Two"]]);
    const dev1 = ev("deviation", { title: "Did it differently", step: 1 });
    const cancel = ev("update", { step: 2, action: "cancel", note: "covered by 1" });
    const dev2 = ev("deviation", { title: "Undone" });
    const dev3 = ev("deviation", { title: "Replaced" });
    const dev4 = ev("deviation", { title: "Replacement", replaces: dev3.id });
    const undo = update(dev2.id, "cancel", { note: "undone" });
    const d = derive([p1, dev1, cancel, dev2, dev3, dev4, undo]);
    expect(d.deviations.map((x) => x.kind)).toEqual(["record", "cancelled", "record"]);
    const [a, b, c] = d.deviations;
    expect((a!.kind === "record" ? a!.record.id : undefined)).toBe(dev1.id);
    expect(b).toMatchObject({ kind: "cancelled", note: "covered by 1", step: { n: 2 } });
    expect((c!.kind === "record" ? c!.record.id : undefined)).toBe(dev4.id);
  });

  it("a step cancelled and then reopened is not a deviation", () => {
    const d = derive([plan([[1, "One"]]), ev("update", { step: 1, action: "cancel", note: "x" }), ev("update", { step: 1, action: "reopen" })]);
    expect(d.deviations).toEqual([]);
  });
});
