import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { currentPr, derive } from "../src/derive.ts";
import { BinderError, readEvents } from "../src/store.ts";
import { writeSession } from "./helpers.ts";
import { fakeGit } from "./store-helpers.ts";
import { childOf, makeRig, planDoc, text } from "./tools-helpers.ts";
import type { Rig } from "./tools-helpers.ts";

let rig: Rig;
afterEach(() => rig && rmSync(rig.tmp, { recursive: true, force: true }));

const steps = (...titles: string[]) => titles.map((title, i) => ({ n: i + 1, title }));
const rejection = (revision: number) =>
  `Not saved: the plan changed (revision ${revision}) after you last saw it. If your change still applies, call again and it will be saved.`;

describe("plan tools", () => {
  it("binder_write_plan saves, names resets and cleared descriptions, and returns structured data", async () => {
    rig = makeRig();
    const first = await rig.call("binder_write_plan", { markdown: planDoc("# Plan", [{ n: 1, title: "Store", description: "d" }, { n: 2, title: "Tools" }]) });
    expect(text(first)).toBe("Plan saved.");
    expect(first.structuredContent).toEqual({ reset: [], cleared: [], renumbered: [] });
    expect(first.details).toEqual({ reset: [], cleared: [], renumbered: [] });
    const second = await rig.call("binder_write_plan", { markdown: planDoc("", [{ n: 1, title: "Store and tools" }, { n: 2, title: "Tools" }]) });
    expect(text(second)).toBe(
      "Plan saved. Step 1 was reset to pending because its title changed. If a step kept its meaning, restore its status with binder_update_step. Description removed from step 1.",
    );
    expect(second.structuredContent).toEqual({ reset: [1], cleared: [1], renumbered: [] });
  });

  it("binder_write_plan errors name what to do; the same plan writes nothing", async () => {
    rig = makeRig();
    await expect(rig.call("binder_write_plan", {})).rejects.toThrow(/exactly one of markdown/);
    await expect(rig.call("binder_write_plan", { markdown: " \n" })).rejects.toThrow(/first plan needs/);
    await expect(rig.call("binder_write_plan", { markdown: "# P\n\n<!--[ step 1 ]-->\n" })).rejects.toThrow(
      "Not saved: line 3: the step has no title; write it on the line after the marker",
    );
    await rig.call("binder_write_plan", { markdown: planDoc("", steps("A")) });
    const n = rig.events().length;
    expect(text(await rig.call("binder_write_plan", { markdown: planDoc("", steps("A")) }))).toBe("Plan saved.");
    expect(rig.events()).toHaveLength(n);
  });

  it("an author goes on the event; a bot or agent without a name is rejected", async () => {
    rig = makeRig();
    await rig.call("binder_add_records", { records: [{ type: "decision", title: "D" }], author: { kind: "human" } });
    expect(rig.events().find((e) => e.type === "decision")!.author).toEqual({ kind: "human", name: "User" });
    await expect(rig.call("binder_add_records", { records: [{ type: "note", title: "N" }], author: { kind: "agent" } })).rejects.toThrow(/author.name is needed/);
  });

  it("binder_write_plan with copy_from_session_id copies the steps with their statuses", async () => {
    rig = makeRig();
    await rig.call("binder_write_plan", { markdown: planDoc("# Source", steps("Store", "Tools")) });
    await rig.call("binder_update_step", { step: 1, action: "resolve" });
    // a second, separate root session
    const other = writeSession(join(rig.tmp, "sessions", "--proj--"), "other-root-1", { cwd: rig.work });
    const host = rig.host({ sessionId: "other-root-1", sessionFile: other.file });
    const result = await rig.call("binder_write_plan", { copy_from_session_id: "root-session" }, host);
    expect(text(result)).toBe("1 Store · done\n2 Tools · pending");
    expect(result.structuredContent).toEqual({
      steps: [
        { n: 1, title: "Store", status: "done" },
        { n: 2, title: "Tools", status: "pending" },
      ],
    });
    await expect(rig.call("binder_write_plan", { copy_from_session_id: "nope" }, host)).rejects.toThrow(/unknown session/);
    await expect(rig.call("binder_write_plan", { copy_from_session_id: "root-session" })).rejects.toThrow(/own binder/);
    // exactly one of markdown and copy_from_session_id
    await expect(rig.call("binder_write_plan", { copy_from_session_id: "  " }, host)).rejects.toThrow(/exactly one of markdown/);
    await expect(rig.call("binder_write_plan", { markdown: "# x", copy_from_session_id: "root-session" }, host)).rejects.toThrow(/exactly one of markdown/);
  });
});

describe("binder_update_step", () => {
  it("saves, and rejects a missing step, a missing note and a missing plan", async () => {
    rig = makeRig();
    await expect(rig.call("binder_update_step", { step: 1, action: "start" })).rejects.toThrow("no plan yet: call binder_write_plan first");
    await rig.call("binder_write_plan", { markdown: planDoc("", steps("A", "B")) });
    const result = await rig.call("binder_update_step", { step: 1, action: "start", commit: "abc1234" });
    expect(text(result)).toBe("Saved.");
    expect(result.structuredContent).toEqual({ id: expect.stringMatching(/^upd_/) });
    expect(rig.state().currentSteps[0]).toMatchObject({ status: "in_progress" });
    await expect(rig.call("binder_update_step", { step: 7, action: "start" })).rejects.toThrow("step 7 is not in the plan (steps: 1–2)");
    await expect(rig.call("binder_update_step", { step: 1, action: "block" })).rejects.toThrow(/note is needed to block/);
    await expect(rig.call("binder_update_step", { step: 1, action: "cancel", note: " " })).rejects.toThrow(/note is needed to cancel/);
    await expect(rig.call("binder_update_step", { step: 1, action: "explode" })).rejects.toThrow(/must be one of/);
    await rig.call("binder_update_step", { step: 1, action: "block", note: "waits for the user" });
    expect(rig.state().currentSteps[0]).toMatchObject({ status: "blocked" });
  });

  it("a stale plan is rejected once, through the tool, and the repeat is saved", async () => {
    rig = makeRig();
    const child = rig.host(childOf(rig));
    await rig.call("binder_write_plan", { markdown: planDoc("", steps("A", "B")) });
    // the child session starts and sees revision 1
    rig.env.seen.markCurrent("child-session-1", rig.events());
    await rig.call("binder_write_plan", { markdown: planDoc("", [...steps("A", "B"), { n: 3, title: "C" }]) });
    await expect(rig.call("binder_update_step", { step: 3, action: "start" }, child)).rejects.toThrow(rejection(2));
    expect(text(await rig.call("binder_update_step", { step: 3, action: "start" }, child))).toBe("Saved.");
    // a stale binder_write_plan
    rig.env.seen.set("child-session-1", 1);
    await expect(rig.call("binder_write_plan", { markdown: planDoc("# x", steps("A", "B")) }, child)).rejects.toThrow(rejection(2));
    expect(text(await rig.call("binder_write_plan", { markdown: planDoc("# x", steps("A", "B")) }, child))).toBe("Plan saved.");
    // and a stale binder_edit_plan
    rig.env.seen.set("child-session-1", 1);
    await expect(rig.call("binder_edit_plan", { edits: [{ old_text: "# x", new_text: "# y" }] }, child)).rejects.toThrow(rejection(3));
    expect(text(await rig.call("binder_edit_plan", { edits: [{ old_text: "# x", new_text: "# y" }] }, child))).toBe("Plan saved.\n  Plan text · lines 1");
  });
});

describe("binder_add_findings and binder_update_finding", () => {
  it("a stale step in the second item of a batch gives the plain rejection, and the repeat saves", async () => {
    rig = makeRig();
    const child = rig.host(childOf(rig));
    await rig.call("binder_write_plan", { markdown: planDoc("", steps("A")) });
    rig.env.seen.markCurrent("child-session-1", rig.events());
    await rig.call("binder_write_plan", { markdown: planDoc("", steps("A", "B")) });
    const batch = { findings: [{ title: "one", step: 1 }, { title: "two", step: 2 }] };
    await expect(rig.call("binder_add_findings", batch, child)).rejects.toMatchObject({ message: rejection(2) });
    expect(rig.state().findings).toHaveLength(0);
    expect(text(await rig.call("binder_add_findings", batch, child)).split("\n")).toHaveLength(2);
    expect(rig.state().findings).toHaveLength(2);
  });

  it("an already recorded finding is returned before its step is checked", async () => {
    rig = makeRig();
    const bob = { kind: "human", name: "bob" };
    const comment = { title: "c", source: "github", external_id: "1", step: 2 };
    await rig.call("binder_write_plan", { markdown: planDoc("", steps("A", "B")) });
    const id = text(await rig.call("binder_add_findings", { author: bob, findings: [comment] }));
    await rig.call("binder_write_plan", { markdown: planDoc("", steps("A")) });
    expect(text(await rig.call("binder_add_findings", { author: bob, findings: [comment] }))).toBe(`${id} already recorded`);
    // a new item with that step still fails
    await expect(rig.call("binder_add_findings", { author: bob, findings: [{ ...comment, external_id: "2" }] })).rejects.toThrow("step 2 is not in the plan");
  });

  it("returns ids in input order, derives the title from the body, keeps severity as given", async () => {
    rig = makeRig();
    const result = await rig.call("binder_add_findings", {
      author: { kind: "agent", name: "reviewer" },
      findings: [
        { title: "Race in manifest create", severity: "P1", file: "src/store.ts", line: 42 },
        { body: "Why not a lock file?\nIt would be simpler.", severity: "needs-thought" },
        { body: "plain" },
      ],
    });
    const ids = text(result).split("\n");
    expect(ids).toHaveLength(3);
    expect(ids.every((id) => id.startsWith("fnd_"))).toBe(true);
    expect(result.structuredContent).toEqual({ ids, recorded: [], edited: [], artifacts: [] });
    const found = rig.events().filter((e) => e.type === "finding");
    expect(found.map((e) => e.id)).toEqual(ids);
    expect(found[0]).toMatchObject({ title: "Race in manifest create", severity: "P1", file: "src/store.ts", line: 42, author: { kind: "agent", name: "reviewer" } });
    expect(found[1]).toMatchObject({ title: "Why not a lock file?", severity: "needs-thought" });
    expect(found[1]!.body).toBe("Why not a lock file?\nIt would be simpler.");
    expect(found[2]).toMatchObject({ title: "plain" });
    expect(found[2]).not.toHaveProperty("severity");
    // author defaults to the writer
    await rig.call("binder_add_findings", { findings: [{ title: "mine" }] });
    expect(rig.events().at(-1)!.author).toEqual({ kind: "agent", name: "main" });
  });

  it("validates: needs a title or body, one-line title, line, empty batch", async () => {
    rig = makeRig();
    await expect(rig.call("binder_add_findings", { findings: [] })).rejects.toThrow(/findings is empty/);
    await expect(rig.call("binder_add_findings", { findings: [{ severity: "P1" }] })).rejects.toThrow("a finding needs a title or a body");
    await expect(rig.call("binder_add_findings", { findings: [{ title: "ok" }, { title: "a\nb" }] })).rejects.toThrow("finding 2: title must be one line");
    await expect(rig.call("binder_add_findings", { findings: [{ title: "x", line: 0 }] })).rejects.toThrow(/line must be/);
    expect(rig.events()).toHaveLength(0);
  });

  it("a finding with source needs an author with a name", async () => {
    rig = makeRig();
    const message = /feedback from outside: set author/;
    await expect(rig.call("binder_add_findings", { findings: [{ title: "c", source: "github", external_id: "1" }] })).rejects.toThrow(message);
    // a human without a name is the user, not a commenter
    await expect(rig.call("binder_add_findings", { author: { kind: "human" }, findings: [{ title: "c", source: "github", external_id: "1" }] })).rejects.toThrow(message);
    expect(rig.events()).toHaveLength(0);
    // the item's author overrides the batch author
    await rig.call("binder_add_findings", {
      author: { kind: "agent", name: "reviewer" },
      findings: [{ title: "c", source: "github", external_id: "1", author: { kind: "human", name: "alice" }, url: "https://x/1", thread: "t1" }],
    });
    expect(rig.events().find((e) => e.type === "finding")).toMatchObject({ source: "github", external_id: "1", author: { kind: "human", name: "alice" }, url: "https://x/1", thread: "t1" });
    // the batch author is enough when it has a name
    await rig.call("binder_add_findings", { author: { kind: "bot", name: "ci" }, findings: [{ title: "d", source: "ci", external_id: "9" }] });
  });

  it("a known source + external_id returns the id: same body, or a new version marked (edited)", async () => {
    rig = makeRig();
    const alice = { kind: "human", name: "alice" };
    const added = await rig.call("binder_add_findings", { author: alice, findings: [{ body: "Rename this", source: "github", external_id: "c1" }] });
    const id = text(added);
    const same = await rig.call("binder_add_findings", { author: alice, findings: [{ body: "Rename this", source: "github", external_id: "c1" }] });
    expect(text(same)).toBe(`${id} already recorded`);
    expect(same.structuredContent).toEqual({ ids: [id], recorded: [id], edited: [], artifacts: [] });
    const edited = await rig.call("binder_add_findings", { author: alice, findings: [{ body: "Rename this to foo", source: "github", external_id: "c1" }] });
    expect(text(edited)).toBe(`${id} already recorded (edited)`);
    expect(edited.structuredContent.edited).toEqual([id]);
    // the same edited text again stores nothing more
    await rig.call("binder_add_findings", { author: alice, findings: [{ body: "Rename this to foo", source: "github", external_id: "c1" }] });
    expect(rig.events().filter((e) => e.type === "finding")).toHaveLength(2);
    const view = rig.state().findings;
    expect(view).toHaveLength(1);
    expect(view[0]).toMatchObject({ id, edited: true, state: "open" });
    // a mixed batch: one new, one known; ids stay in input order
    const mixed = await rig.call("binder_add_findings", {
      author: alice,
      findings: [{ title: "new", source: "github", external_id: "c2" }, { body: "Rename this to foo", source: "github", external_id: "c1" }],
    });
    const [first, second] = text(mixed).split("\n");
    expect(first).toMatch(/^fnd_\w+$/);
    expect(second).toBe(`${id} already recorded`);
  });

  it("two items with the same source + external_id in one batch are one finding", async () => {
    rig = makeRig();
    const alice = { kind: "human", name: "alice" };
    const result = await rig.call("binder_add_findings", {
      author: alice,
      findings: [{ body: "a", source: "github", external_id: "c1" }, { body: "a", source: "github", external_id: "c1" }, { body: "b", source: "github", external_id: "c1" }],
    });
    const [first, second, third] = text(result).split("\n");
    expect(second).toBe(`${first} already recorded`);
    expect(third).toBe(`${first} already recorded (edited)`);
    expect(rig.state().findings).toHaveLength(1);
  });

  it("step on a comment is validated against the plan", async () => {
    rig = makeRig();
    const bob = { kind: "human", name: "bob" };
    await expect(rig.call("binder_add_findings", { author: bob, findings: [{ title: "c", source: "github", external_id: "1", step: 2 }] })).rejects.toThrow("no plan yet");
    await rig.call("binder_write_plan", { markdown: planDoc("", steps("A", "B")) });
    await rig.call("binder_add_findings", { author: bob, findings: [{ title: "c", source: "github", external_id: "1", step: 2 }] });
    expect(rig.state().currentSteps[1]!.history.map((e) => e.type)).toEqual(["finding"]);
    await expect(rig.call("binder_add_findings", { author: bob, findings: [{ title: "c", step: 9 }] })).rejects.toThrow("step 9 is not in the plan (steps: 1–2)");
  });

  it("binder_update_finding: actions, notes, wrong-kind ids", async () => {
    rig = makeRig();
    const id = text(await rig.call("binder_add_findings", { findings: [{ title: "F" }] }));
    await rig.call("binder_add_verifications", { verifications: [{ title: "npm test", result: "pass" }] });
    const ver = rig.events().find((e) => e.type === "verification")!.id;
    expect(text(await rig.call("binder_update_finding", { id, action: "block", note: "needs the user" }))).toBe("Saved.");
    expect(rig.state().findings[0]!.state).toBe("blocked");
    await rig.call("binder_update_finding", { id, action: "reply", note: "looking" });
    expect(rig.state().findings[0]!.state).toBe("blocked");
    await rig.call("binder_update_finding", { id, action: "resolve", commit: "abc1234" });
    expect(rig.state().findings[0]!.state).toBe("resolved");
    await rig.call("binder_update_finding", { id, action: "reopen" });
    await rig.call("binder_update_finding", { id, action: "cancel", note: "duplicate" });
    expect(rig.state().findings[0]).toMatchObject({ state: "cancelled" });
    for (const action of ["block", "reply", "cancel"]) {
      await expect(rig.call("binder_update_finding", { id, action })).rejects.toThrow(new RegExp(`note is needed to ${action}`));
    }
    await expect(rig.call("binder_update_finding", { id: ver, action: "resolve" })).rejects.toThrow(`${ver} is a verification: use binder_cancel`);
    await expect(rig.call("binder_update_finding", { id: "rec_01JZZZ", action: "resolve" })).rejects.toThrow("rec_01JZZZ is a record: use binder_cancel");
    await expect(rig.call("binder_update_finding", { id: "fnd_01JZZZ", action: "resolve" })).rejects.toThrow("fnd_01JZZZ is not in this binder");
    await expect(rig.call("binder_update_finding", { id: "xyz", action: "resolve" })).rejects.toThrow(/not a binder id/);
    await expect(rig.call("binder_update_finding", { id, action: "close" })).rejects.toThrow(/must be one of/);
  });
});

describe("verifications and records", () => {
  it("binder_add_verifications returns ids; step is validated; cancel needs a note and the right id", async () => {
    rig = makeRig();
    await rig.call("binder_write_plan", { markdown: planDoc("", steps("A")) });
    const result = await rig.call("binder_add_verifications", {
      verifications: [{ title: "npm test", result: "fail", body: "2 failed", step: 1, commit: "abc1234" }, { title: "lint", result: "pass" }],
      author: { kind: "agent", name: "reviewer" },
    });
    const ids = text(result).split("\n");
    expect(ids).toHaveLength(2);
    expect(rig.state().currentSteps[0]!.verification).toMatchObject({ id: ids[0], state: "fail" });
    expect(rig.events().find((e) => e.id === ids[0])).toMatchObject({ title: "npm test", result: "fail", body: "2 failed", step: 1, commit: "abc1234", author: { name: "reviewer" } });
    await expect(rig.call("binder_add_verifications", { verifications: [{ title: "x", result: "pass", step: 4 }] })).rejects.toThrow("step 4 is not in the plan (steps: 1)");
    await expect(rig.call("binder_add_verifications", { verifications: [{ title: " ", result: "pass" }] })).rejects.toThrow(/needs a title/);

    await expect(rig.call("binder_cancel", { id: ids[0] })).rejects.toThrow("a note is needed to cancel a verification");
    expect(text(await rig.call("binder_cancel", { id: ids[0], note: "ran the wrong suite" }))).toBe("Saved.");
    expect(rig.state().verifications[0]!.state).toBe("cancelled");
    const fnd = text(await rig.call("binder_add_findings", { findings: [{ title: "F" }] }));
    await expect(rig.call("binder_cancel", { id: fnd, note: "x" })).rejects.toThrow(`${fnd} is a finding: use binder_update_finding`);
  });

  it("binder_add_records type pr: needs an http(s) url; the latest active one is the binder's PR, any platform", async () => {
    rig = makeRig();
    await expect(rig.call("binder_add_records", { records: [{ type: "pr", title: "x" }] })).rejects.toThrow("a pr needs url");
    await expect(rig.call("binder_add_records", { records: [{ type: "pr", url: "github.com/a/b/pull/1" }] })).rejects.toThrow("a pr needs url");
    await expect(rig.call("binder_add_records", { records: [{ type: "note", title: "n", url: "https://x" }] })).rejects.toThrow("url is for type pr only");

    const first = text(await rig.call("binder_add_records", { records: [{ type: "pr", url: " https://github.com/a/b/pull/12 " }] }));
    expect(rig.events().find((e) => e.id === first)).toMatchObject({ type: "pr", url: "https://github.com/a/b/pull/12" });
    expect(currentPr(rig.state())).toEqual({ url: "https://github.com/a/b/pull/12", number: 12 });
    // without a title, the url is its title
    expect(text(await rig.call("binder_get", { id: first }))).toContain("Title: https://github.com/a/b/pull/12");

    const second = text(await rig.call("binder_add_records", { records: [{ type: "pr", title: "Fix", url: "https://gitlab.com/a/b/-/merge_requests/3" }] }));
    expect(currentPr(rig.state())).toEqual({ url: "https://gitlab.com/a/b/-/merge_requests/3", number: 3 });
    await rig.call("binder_cancel", { id: second, note: "wrong repo" });
    expect(currentPr(rig.state())?.number).toBe(12);
  });

  it("binder_add_records: types, deviation step, replaces, cites, title or body", async () => {
    rig = makeRig();
    await rig.call("binder_write_plan", { markdown: planDoc("", steps("A")) });
    const result = await rig.call("binder_add_records", {
      records: [
        { type: "requirement", title: "Works offline" },
        { type: "decision", title: "Use JSONL", body: "Because it appends" },
        { type: "deviation", step: 1, body: "Planned X, did Y, because Z" },
      ],
    });
    const [req, dec, dev] = text(result).split("\n") as [string, string, string];
    expect(rig.state().records.map((r) => [r.type, r.state])).toEqual([["requirement", "active"], ["decision", "active"], ["deviation", "active"]]);
    expect(rig.events().find((e) => e.id === dev)).toMatchObject({ type: "deviation", step: 1 });
    expect(rig.state().deviations).toHaveLength(1);

    await expect(rig.call("binder_add_records", { records: [{ type: "note" }] })).rejects.toThrow("a note needs a title or a body");
    await expect(rig.call("binder_add_records", { records: [{ type: "note", title: "n", step: 1 }] })).rejects.toThrow("step is for type deviation only");
    await expect(rig.call("binder_add_records", { records: [{ type: "deviation", title: "d", step: 5 }] })).rejects.toThrow("step 5 is not in the plan");
    await expect(rig.call("binder_add_records", { records: [{ type: "note", title: "n", cites: ["hello"] }] })).rejects.toThrow(/cites/);

    const fnd = text(await rig.call("binder_add_findings", { findings: [{ title: "F" }] }));
    await expect(rig.call("binder_add_records", { records: [{ type: "decision", title: "d2", replaces: fnd }] })).rejects.toThrow(`${fnd} is a finding, not a record`);
    const replaced = await rig.call("binder_add_records", {
      records: [{ type: "decision", title: "Use SQLite", replaces: dec, cites: [fnd, "session:abc#def"] }],
    });
    expect(rig.state().byId.get(dec)).toMatchObject({ state: "replaced", replacedBy: text(replaced) });

    await expect(rig.call("binder_cancel", { id: req })).rejects.toThrow("a note is needed to cancel a record");
    expect(text(await rig.call("binder_cancel", { id: req, note: "dropped" }))).toBe("Saved.");
    expect(rig.state().byId.get(req)).toMatchObject({ state: "cancelled" });
    await expect(rig.call("binder_cancel", { id: fnd, note: "x" })).rejects.toThrow(`${fnd} is a finding: use binder_update_finding`);
    await expect(rig.call("binder_cancel", { id: "nope", note: "x" })).rejects.toThrow('"nope" is not a binder id');
  });
});

describe("artifacts through the tools", () => {
  it("move: the line names the new path; the file is gone from the source", async () => {
    rig = makeRig();
    const png = rig.file("ai-evidence/tui.png", "png-bytes");
    const result = await rig.call("binder_add_verifications", {
      verifications: [{ title: "tui", result: "pass", artifacts: [{ path: "ai-evidence/tui.png", caption: "the TUI" }] }],
    });
    const [id, line] = text(result).split("\n") as [string, string];
    expect(id).toMatch(/^ver_/);
    expect(line).toMatch(/^ai-evidence\/tui\.png moved to .*\/artifacts\/[0-9a-f]{12}-tui\.png \(binder record: read it, keep it unchanged\)$/);
    const to = result.structuredContent.artifacts[0].to as string;
    expect(line).toContain(to);
    expect(readFileSync(to, "utf8")).toBe("png-bytes");
    expect(existsSync(png)).toBe(false);
    expect(rig.events().find((e) => e.id === id)!.artifacts).toEqual([{ path: expect.stringMatching(/^artifacts\/[0-9a-f]{12}-tui\.png$/), caption: "the TUI", size: 9 }]);
  });

  it("copy mode copies and says copied; a tracked file is an error only in move mode", async () => {
    rig = makeRig({ artifacts: "copy", git: fakeGit({ isTracked: () => true }) });
    const file = rig.file("log.txt", "log");
    const result = await rig.call("binder_add_records", { records: [{ type: "note", title: "n", artifacts: [{ path: file }] }] });
    expect(text(result)).toMatch(/log\.txt copied to .*artifacts.* \(binder record: read it, keep it unchanged\)/);
    expect(existsSync(file)).toBe(true);

    const moving = makeRig({ git: fakeGit({ isTracked: () => true }) });
    const tracked = moving.file("tracked.txt");
    await expect(moving.call("binder_add_findings", { findings: [{ title: "t", artifacts: [{ path: tracked }] }] })).rejects.toThrow(/tracked by git.*untracked copy/);
    expect(moving.events()).toHaveLength(0);
    expect(existsSync(tracked)).toBe(true);
    rmSync(moving.tmp, { recursive: true, force: true });
  });

  it("binder_update_finding takes artifacts; an artifact of a finding that was already recorded is not stored", async () => {
    rig = makeRig();
    const shot = rig.file("fix.png", "fix");
    const id = text(await rig.call("binder_add_findings", { findings: [{ title: "F" }] }));
    const result = await rig.call("binder_update_finding", { id, action: "resolve", artifacts: [{ path: shot, caption: "after" }] });
    expect(text(result)).toMatch(/^Saved\.\n.*fix\.png moved to /);
    expect(rig.state().findings[0]!.updates[0]!.event.artifacts).toHaveLength(1);
    await expect(rig.call("binder_update_finding", { id, action: "reply", note: "x", artifacts: [{ path: join(rig.work, "missing.png") }] })).rejects.toThrow(/not found/);

    const alice = { kind: "human", name: "alice" };
    await rig.call("binder_add_findings", { author: alice, findings: [{ title: "c", source: "gh", external_id: "1" }] });
    const again = rig.file("again.png");
    const second = await rig.call("binder_add_findings", { author: alice, findings: [{ title: "c", source: "gh", external_id: "1", artifacts: [{ path: again }] }] });
    expect(text(second)).toMatch(/already recorded\n.*again\.png not stored/);
    expect(existsSync(again)).toBe(true);
  });
});

describe("binder_set_meta", () => {
  it("sets pr, title and related; related resolves to the root session id", async () => {
    rig = makeRig();
    expect(text(await rig.call("binder_set_meta", { key: "pr", value: "https://github.com/ak/pi-binder/pull/42" }))).toBe("Saved.");
    expect(text(await rig.call("binder_set_meta", { key: "title", value: " My binder " }))).toBe("Saved.");
    expect(rig.events().find((e) => e.key === "pr")).toMatchObject({ value: "https://github.com/ak/pi-binder/pull/42", number: 42 });
    expect(rig.events().find((e) => e.key === "title")!.value).toBe("My binder");

    // another binder with a child session: the child id resolves to its root
    const other = writeSession(join(rig.tmp, "sessions", "--proj--"), "other-root-9", { cwd: rig.work });
    writeSession(other.file.replace(/\.jsonl$/, "/run-1/run-0"), "other-child-9", { parentSession: other.file, fileName: "session.jsonl" });
    const result = await rig.call("binder_set_meta", { key: "related", value: "other-child" });
    expect(text(result)).toBe("Saved. Related binder: other-root-9");
    expect(result.structuredContent).toEqual({ key: "related", value: "other-root-9" });
    expect(rig.events().find((e) => e.key === "related")!.value).toBe("other-root-9");

    await expect(rig.call("binder_set_meta", { key: "related", value: "root-session-1" })).rejects.toThrow(/own binder/);
    await expect(rig.call("binder_set_meta", { key: "related", value: "zzz" })).rejects.toThrow(/unknown session/);
    const longTitle = rig.call("binder_set_meta", { key: "title", value: "a\nb" });
    await expect(longTitle).rejects.toThrow("title must be one line");
    await expect(longTitle).rejects.not.toThrow(/body/);
    await expect(rig.call("binder_set_meta", { key: "pr", value: " " })).rejects.toThrow(/pull request URL/);
    expect(derive(rig.events()).meta.get("title")).toHaveLength(1);
  });
});

describe("session handling", () => {
  it("a session without a session file gets a tool error from the store", async () => {
    rig = makeRig();
    const host = rig.host();
    host.sessionManager.getSessionFile = () => undefined;
    await expect(rig.call("binder_write_plan", { markdown: "# x" }, host)).rejects.toThrow(BinderError);
    await expect(rig.call("binder_status", {}, host)).rejects.toThrow("This session has no session file (--no-session), so it has no binder.");
    await expect(rig.call("binder_enable", {}, host)).rejects.toThrow(/no binder/);
    expect(rig.active).not.toContain("binder_status");
  });

  it("a child writes into the root's binder, with its own writer name", async () => {
    rig = makeRig();
    const child = rig.host(childOf(rig, "child-aaaa-1234"));
    await rig.call("binder_add_findings", { findings: [{ title: "from child" }] }, child);
    const events = readEvents(join(rig.storageDir, rig.root.rootId));
    expect(events.find((e) => e.type === "finding")).toMatchObject({ session: "child-aaaa-1234", recorded_by: { name: "subagent:1234", model: "test/model-1" }, entry: "entry-1" });
  });

  it("warns about a bad config once per session", async () => {
    rig = makeRig();
    rig.config.value = { ...rig.config.value, warning: "pi-binder.json: bad" };
    const host = rig.host();
    await rig.call("binder_status", {}, host);
    await rig.call("binder_status", {}, host);
    expect(host.ui.notify).toHaveBeenCalledTimes(1);
    expect(host.ui.notify).toHaveBeenCalledWith("pi-binder.json: bad", "warning");
    const other = rig.host(childOf(rig));
    await rig.call("binder_status", {}, other);
    expect(other.ui.notify).toHaveBeenCalledTimes(1);
  });
});
