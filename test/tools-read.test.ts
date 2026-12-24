import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import piBinder from "../src/index.ts";
import { binderTools } from "../src/pi/tool.ts";
import { BINDER_TOOL_NAMES } from "../src/tools/index.ts";
import { fakeGit } from "./store-helpers.ts";
import { childOf, makeRig, planDoc, text } from "./tools-helpers.ts";
import type { Rig } from "./tools-helpers.ts";

let rig: Rig;
afterEach(() => rig && rmSync(rig.tmp, { recursive: true, force: true }));

const steps = (count: number) => Array.from({ length: count }, (_, i) => ({ n: i + 1, title: `Step number ${i + 1}` }));

describe("registration", () => {
  it("has twelve tools; only binder_enable is active by default and has a snippet; flat schemas", () => {
    rig = makeRig();
    const tools = binderTools(rig.env);
    expect(tools).toHaveLength(12);
    expect(tools.filter((t) => t.defaultActive).map((t) => t.name)).toEqual(["binder_enable"]);
    expect(tools.map((t) => t.name).filter((n) => n !== "binder_enable").sort()).toEqual([...BINDER_TOOL_NAMES].sort());
    // a snippet would repeat the description in the system prompt
    expect(tools.filter((t) => t.promptSnippet).map((t) => t.name)).toEqual(["binder_enable"]);
    for (const tool of tools) {
      expect(tool.outputSchema, tool.name).toBeTruthy();
      expect(tool.description.length, tool.name).toBeGreaterThan(20);
      const schema = JSON.stringify(tool.parameters);
      expect(schema, tool.name).not.toMatch(/anyOf|oneOf|allOf/);
      // each guideline names a binder tool
      for (const guideline of tool.promptGuidelines ?? []) expect(guideline, tool.name).toMatch(/binder_[a-z_]+|^The binder tools/);
    }
    expect(tools.find((t) => t.name === "binder_enable")!.promptSnippet).toBe(
      "Turn on the binder tools when the user or a skill asks to add a plan or work in the binder.",
    );
    // the purpose bullet is on binder_status and not on binder_enable
    expect(tools.find((t) => t.name === "binder_status")!.promptGuidelines![0]).toMatch(/^The binder tools keep the engineering story/);
    expect(tools.find((t) => t.name === "binder_enable")!.promptGuidelines).toBeUndefined();
    // schemas say where a note is needed
    const step = JSON.stringify(tools.find((t) => t.name === "binder_update_step")!.parameters);
    expect(step).toContain("Required for block and cancel");
  });

  it("the extension registers the tools and marks the plan as seen at session_start", async () => {
    rig = makeRig();
    const registered: any[] = [];
    const handlers = new Map<string, (event: any, ctx: any) => unknown>();
    piBinder(
      {
        registerTool: (t: any) => registered.push(t),
        registerCommand: () => {},
        registerShortcut: () => {},
        on: (name: string, h: any) => handlers.set(name, h),
        getActiveTools: () => [],
        setActiveTools: () => {},
      } as never,
      rig.env,
    );
    expect(registered.map((t) => t.name)).toHaveLength(12);

    // the real handler: the child has seen the plan when it starts, so a step another session adds later is stale for it
    await rig.call("binder_write_plan", { markdown: planDoc("", [{ n: 1, title: "A" }]) });
    const child = rig.host(childOf(rig));
    handlers.get("session_start")!({}, child);
    await rig.call("binder_write_plan", { markdown: planDoc("", [{ n: 1, title: "A" }, { n: 2, title: "B" }]) });
    await expect(rig.call("binder_update_step", { step: 2, action: "start" }, child)).rejects.toThrow(/^Not saved: the plan changed \(revision 2\)/);
    expect(text(await rig.call("binder_update_step", { step: 2, action: "start" }, child))).toBe("Saved.");
  });
});

describe("binder_enable", () => {
  it("returns the state texts and turns the tools on", async () => {
    rig = makeRig();
    expect(text(await rig.call("binder_enable"))).toBe(
      "Binder tools enabled. No binder yet; it starts with the first write. If you have a plan, record it with binder_write_plan.",
    );
    expect(BINDER_TOOL_NAMES.every((n) => rig.active.includes(n))).toBe(true);
    // binder_enable has done its job: it leaves the active set
    expect(rig.active.slice(0, 2)).toEqual(["read", "bash"]);
    expect(rig.active).not.toContain("binder_enable");

    // already enabled
    expect(text(await rig.call("binder_enable"))).toBe(
      "Binder tools are already enabled. No binder yet; it starts with the first write. If you have a plan, record it with binder_write_plan.",
    );

    await rig.call("binder_add_findings", { findings: [{ title: "F" }] });
    expect(text(await rig.call("binder_enable"))).toBe("Binder tools are already enabled. The binder has no plan.");

    await rig.call("binder_write_plan", { markdown: planDoc("# P", steps(5)) });
    await rig.call("binder_update_step", { step: 1, action: "resolve" });
    await rig.call("binder_update_step", { step: 2, action: "resolve" });
    await rig.call("binder_add_findings", { findings: [{ title: "G" }] });
    const result = await rig.call("binder_enable");
    expect(text(result)).toBe("Binder tools are already enabled. Plan revision 1, steps 2/5 done, 2 findings open. Read binder_status before you continue.");
    expect(result.structuredContent).toMatchObject({ already_enabled: true, binder: "plan", revision: 1, steps_done: 2, steps_total: 5, findings_open: 2 });
  });

  it("first-time text with a plan, and a partly active set", async () => {
    rig = makeRig({ active: ["binder_enable", "binder_status"] });
    await rig.call("binder_write_plan", { markdown: planDoc("", steps(3)) });
    expect(text(await rig.call("binder_enable"))).toBe("Binder tools enabled. Plan revision 1, steps 0/3 done, 0 findings open. Read binder_status before you continue.");
    expect(rig.active.filter((n) => n === "binder_status")).toHaveLength(1);
  });
});

describe("binder_status", () => {
  it("says when there is no binder, then no plan", async () => {
    rig = makeRig();
    expect(text(await rig.call("binder_status"))).toBe("No binder yet: it starts with the first write. No plan.");
    await rig.call("binder_add_findings", { findings: [{ title: "F" }] });
    expect(text(await rig.call("binder_status"))).toMatch(/^No plan\.\nOpen findings \(1\):\n {2}fnd_\w+ F$/);
  });

  it("lists plan, findings, failed checks, deviations, requirements, decisions, branch and PR with ids", async () => {
    rig = makeRig({ git: fakeGit({ headAndBranch: () => ({ head: "a".repeat(40), branch: "feat/x" }) }) });
    await rig.call("binder_write_plan", { markdown: planDoc("# Ship it\n\ntext", [{ n: 1, title: "Store" }, { n: 2, title: "Tools" }]) });
    await rig.call("binder_update_step", { step: 1, action: "resolve" });
    await rig.call("binder_update_step", { step: 2, action: "start" });
    const fnd = text(await rig.call("binder_add_findings", { author: "agent:reviewer", findings: [{ title: "Race", severity: "P1", step: 2 }, { title: "Wait", body: "b" }] })).split("\n");
    await rig.call("binder_update_finding", { id: fnd[1], action: "block", note: "asks the user" });
    await rig.call("binder_add_verifications", { verifications: [{ title: "npm test", result: "fail", step: 2 }, { title: "lint", result: "fail" }, { title: "build", result: "fail", step: 1 }] });
    await rig.call("binder_add_verifications", { verifications: [{ title: "lint", result: "pass" }, { title: "build (after fix)", result: "pass", step: 1 }] });
    const recs = text(
      await rig.call("binder_add_records", {
        records: [{ type: "requirement", title: "Works offline" }, { type: "decision", title: "Use JSONL" }, { type: "deviation", title: "Did Y", step: 2 }, { type: "note", title: "side note" }],
      }),
    ).split("\n");
    await rig.call("binder_add_records", { records: [{ type: "pr", url: "https://github.com/a/b/pull/7" }] });

    const result = await rig.call("binder_status");
    const out = text(result);
    expect(out).toContain("Plan: Ship it · revision 1 · 1/2 steps done");
    expect(out).toContain("  1 Store · done · lines 5–6\n  2 Tools · in progress · lines 8–9\n");
    expect(result.structuredContent.steps).toEqual([
      { n: 1, title: "Store", status: "done", start: 5, end: 6 },
      { n: 2, title: "Tools", status: "in_progress", start: 8, end: 9 },
    ]);
    expect(out).toContain(`Open findings (1):\n  ${fnd[0]} Race · P1 · step 2`);
    expect(out).toContain(`Blocked findings (1):\n  ${fnd[1]} Wait · blocked`);
    expect(out).toMatch(/Failed verifications \(1\):\n {2}ver_\w+ npm test · step 2\n/);
    expect(out).not.toContain("lint");
    expect(out).not.toContain("build");
    expect(out).toContain(`Deviations from the plan: 1:\n  ${recs[2]} Did Y`);
    expect(out).toContain(`Requirements (1):\n  ${recs[0]} Works offline`);
    expect(out).toContain(`Decisions (1):\n  ${recs[1]} Use JSONL`);
    expect(out).not.toContain("side note");
    expect(out).toContain("Branch: feat/x · PR: https://github.com/a/b/pull/7");
    expect(out.length).toBeLessThan(2048);
    expect(result.structuredContent).toMatchObject({ revision: 1, branch: "feat/x", pr: "https://github.com/a/b/pull/7" });
  });

  it("is bounded: over 30 steps only the open ones, 20 requirements and decisions then a count", async () => {
    rig = makeRig();
    await rig.call("binder_write_plan", { markdown: planDoc("", steps(45)) });
    for (let n = 1; n <= 40; n++) await rig.call("binder_update_step", { step: n, action: "resolve" });
    await rig.call("binder_add_records", {
      records: [
        ...Array.from({ length: 25 }, (_, i) => ({ type: "requirement", title: `Requirement ${i + 1}` })),
        ...Array.from({ length: 22 }, (_, i) => ({ type: "decision", title: `Decision ${i + 1}` })),
      ],
    });
    const out = text(await rig.call("binder_status"));
    expect(out).toContain("40/45 steps done");
    expect(out).toContain("(45 steps; only the 5 open ones are listed)");
    expect(out.match(/^ {2}\d+ Step number/gm)).toHaveLength(5);
    expect(out).toContain("  45 Step number 45 · pending · lines 133–134");
    expect(out).not.toContain("Step number 40 ·");
    expect(out.match(/^ {2}rec_\w+ Requirement/gm)).toHaveLength(20);
    expect(out).toContain("Requirements (25):");
    expect(out).toContain("  … and 5 more");
    expect(out.match(/^ {2}rec_\w+ Decision/gm)).toHaveLength(20);
    expect(out).toContain("  … and 2 more");

    // exactly 30 steps are all listed
    await rig.call("binder_write_plan", { markdown: planDoc("", steps(30)) });
    const thirty = text(await rig.call("binder_status"));
    expect(thirty.match(/^ {2}\d+ Step number/gm)).toHaveLength(30);
    expect(thirty).not.toContain("only the");
  });

  it("moves the last seen plan revision", async () => {
    rig = makeRig();
    const child = rig.host(childOf(rig));
    await rig.call("binder_write_plan", { markdown: planDoc("", steps(2)) });
    rig.env.seen.set("child-session-1", 1);
    await rig.call("binder_write_plan", { markdown: planDoc("", [...steps(2), { n: 3, title: "New" }]) });
    await rig.call("binder_status", {}, child);
    expect(text(await rig.call("binder_update_step", { step: 3, action: "start" }, child))).toBe("Saved.");
    // binder_read_plan moves it too
    await rig.call("binder_write_plan", { markdown: planDoc("", [...steps(3), { n: 4, title: "Newer" }]) });
    await rig.call("binder_read_plan", {}, child);
    expect(text(await rig.call("binder_update_step", { step: 4, action: "start" }, child))).toBe("Saved.");
  });
});

describe("binder_read_plan, binder_get", () => {
  it("binder_read_plan returns the document the agent wrote, with the steps as data; an error without a plan", async () => {
    rig = makeRig();
    await expect(rig.call("binder_read_plan")).rejects.toThrow("no plan yet: call binder_write_plan first");
    const doc = planDoc("# Plan\n\nBody", [{ n: 1, title: "A", description: "Scope" }, { n: 2, title: "B" }]);
    await rig.call("binder_write_plan", { markdown: doc });
    await rig.call("binder_update_step", { step: 1, action: "resolve" });
    const result = await rig.call("binder_read_plan");
    expect(text(result)).toBe(`revision 1 · lines 1–11 of 11\n${doc.trimEnd()}`);
    expect(result.structuredContent).toEqual({
      document: doc.trimEnd(),
      revision: 1,
      range: { start: 1, end: 11 },
      total_lines: 11,
      steps: [
        { n: 1, title: "A", status: "done", start: 5, end: 8 },
        { n: 2, title: "B", status: "pending", start: 10, end: 11 },
      ],
    });
  });

  it("round trip: set, read, edit, and read one step by the range from binder_status; a stale offset warns", async () => {
    rig = makeRig();
    const child = rig.host(childOf(rig));
    await rig.call("binder_write_plan", { markdown: planDoc("# Plan", [{ n: 1, title: "A", description: "Do A." }, { n: 2, title: "B", description: "Do B." }]) });
    const read = text(await rig.call("binder_read_plan")).split("\n").slice(1).join("\n");
    // the document read back is the document to send back: no change, no new revision
    expect(text(await rig.call("binder_write_plan", { markdown: read }))).toBe("Plan saved.");
    expect(rig.state().revisions).toHaveLength(1);

    rig.env.seen.markCurrent("child-session-1", rig.events());
    const edited = await rig.call("binder_edit_plan", { edits: [{ old_text: "Do A.", new_text: "Do A.\n\nWith detail." }] });
    expect(text(edited)).toBe("Plan saved.\n  1 A · lines 3–8\nOther steps moved: binder_status lists their new line ranges.");
    expect(edited.structuredContent).toEqual({ reset: [], cleared: [], renumbered: [], revision: 2, steps: [{ n: 1, title: "A", start: 3, end: 8 }] });

    // the child's ranges are from revision 1: reading by line warns, and works
    const stale = text(await rig.call("binder_read_plan", { offset: 9, limit: 4 }, child));
    expect(stale.split("\n")[0]).toBe("The plan changed since you last saw it (now revision 2): line ranges may have moved. Read binder_status again for the new ones.");
    const status = text(await rig.call("binder_status", {}, child));
    const [, start, end] = /2 B · pending · lines (\d+)–(\d+)/.exec(status)!;
    const step = text(await rig.call("binder_read_plan", { offset: Number(start), limit: Number(end) - Number(start) + 1 }, child));
    expect(step).toBe("revision 2 · lines 10–13 of 13\n<!--[ step 2 ]-->\n## B\n\nDo B.");
  });

  it("binder_get returns one item with state, updates and artifacts", async () => {
    rig = makeRig();
    const shot = rig.file("shot.png", "png");
    const id = text(await rig.call("binder_add_findings", { findings: [{ title: "Race", body: "Two writers race.", severity: "P1", file: "src/store.ts", line: 42 }] }));
    await rig.call("binder_update_finding", { id, action: "reply", note: "Looking at it" });
    await rig.call("binder_update_finding", { id, action: "resolve", note: "Fixed", commit: "abc1234", artifacts: [{ path: shot, caption: "after" }] });
    const result = await rig.call("binder_get", { id });
    const out = text(result);
    expect(out).toContain(`${id} finding · resolved`);
    expect(out).toContain("Title: Race");
    expect(out).toContain("severity: P1");
    expect(out).toContain("file: src/store.ts · line: 42");
    expect(out).toContain("Two writers race.");
    expect(out).toMatch(/Updates:\n- .* reply · main: Looking at it\n- .* resolve · main · abc1234: Fixed/);
    expect(out).toMatch(/Artifacts:\n- .*shot\.png — after/);
    expect(result.structuredContent).toMatchObject({
      id,
      type: "finding",
      state: "resolved",
      event: { id, title: "Race", severity: "P1" },
      updates: [{ action: "reply", note: "Looking at it" }, { action: "resolve", commit: "abc1234" }],
      artifacts: [{ caption: "after", size: 3 }],
    });
    expect(result.structuredContent.artifacts[0].path).toMatch(/artifacts\/[0-9a-f]{12}-shot\.png$/);
    await expect(rig.call("binder_get", { id: "fnd_01JNOPE" })).rejects.toThrow("fnd_01JNOPE is not in this binder");
    await expect(rig.call("binder_get", { id: "hello" })).rejects.toThrow(/not a binder id.*or use "report"/);
    // verifications and plan revisions can be read too
    const ver = text(await rig.call("binder_add_verifications", { verifications: [{ title: "npm test", result: "pass", body: "ok" }] }));
    expect(text(await rig.call("binder_get", { id: ver }))).toContain(`${ver} verification · pass`);
  });

  it("binder_get report has all sections", async () => {
    rig = makeRig({ git: fakeGit({ headAndBranch: () => ({ head: "b".repeat(40), branch: "feat/r" }) }) });
    const shot = rig.file("evidence.png", "png");
    await rig.call("binder_write_plan", { markdown: planDoc("# Plan text", [{ n: 1, title: "Store", description: "The store" }, { n: 2, title: "Tools" }, { n: 3, title: "Dropped" }]) });
    await rig.call("binder_update_step", { step: 1, action: "resolve", commit: "abc1234", note: "done well" });
    await rig.call("binder_update_step", { step: 3, action: "cancel", note: "not needed" });
    const f = text(await rig.call("binder_add_findings", { findings: [{ title: "Race", body: "Body of race", severity: "P1", file: "a.ts", line: 3 }] }));
    await rig.call("binder_update_finding", { id: f, action: "resolve", note: "fixed it" });
    await rig.call("binder_add_verifications", {
      verifications: [{ title: "npm test", result: "pass", body: "all green", step: 1, artifacts: [{ path: shot, caption: "run" }] }, { title: "bad", result: "fail" }],
    });
    const bad = rig.state().verifications[1]!.id;
    await rig.call("binder_cancel", { id: bad, note: "wrong suite" });
    const recs = text(
      await rig.call("binder_add_records", { records: [{ type: "requirement", title: "Offline", body: "Must work offline" }, { type: "deviation", step: 2, title: "Did Y", body: "Planned X, did Y" }, { type: "note", title: "Old note" }] }),
    ).split("\n");
    await rig.call("binder_cancel", { id: recs[2], note: "stale" });
    await rig.call("binder_add_records", { records: [{ type: "pr", url: "https://github.com/a/b/pull/9" }] });

    const result = await rig.call("binder_get", { id: " report " });
    const out = text(result);
    expect(out).toMatch(/^# Binder report: Plan text/);
    expect(out).toContain("## Steps (plan revision 1)");
    expect(out).toContain("### 1 Store · done\nThe store\nCommit: abc1234\nNote: done well\nLatest verification:");
    expect(out).toContain("### 3 Dropped · cancelled");
    expect(out).toContain("## Deviations from the plan");
    expect(out).toContain(`### ${recs[1]} Did Y\nPlanned X, did Y`);
    expect(out).toContain("- step 3 Dropped cancelled: not needed");
    expect(out).toContain(`### ${f} Race · resolved · P1\na.ts:3 · by main`);
    expect(out).toContain("Body of race");
    expect(out).toMatch(/Thread:\n- .* resolve · main: fixed it/);
    expect(out).toMatch(/### ver_\w+ npm test · pass · step 1\nall green/);
    expect(out).toContain(`- ${bad} bad · was fail · cancelled: wrong suite`);
    expect(out).toContain(`### ${recs[0]} Offline\nMust work offline`);
    expect(out).toContain(`- ${recs[2]} note Old note · cancelled: stale`);
    expect(out).toMatch(/## Artifacts\n\n- .*evidence\.png — run/);
    expect(out).toContain("- branch feat/r");
    expect(out).toContain("- PR https://github.com/a/b/pull/9");
    // the plan text itself is in binder_read_plan
    expect(out).not.toContain("# Plan text\n");
    expect(result.structuredContent).toMatchObject({
      plan_revision: 1,
      branch: "feat/r",
      pr: "https://github.com/a/b/pull/9",
      steps: [{ n: 1, status: "done", commit: "abc1234" }, { n: 2 }, { n: 3, status: "cancelled", note: "not needed" }],
    });
    expect(result.structuredContent.findings[0].updates).toHaveLength(1);
    expect(result.structuredContent.artifacts).toHaveLength(1);
  });

  it("binder_get report works on an empty binder", async () => {
    rig = makeRig();
    const out = text(await rig.call("binder_get", { id: "report" }));
    expect(out).toContain("No plan.");
  });
});
