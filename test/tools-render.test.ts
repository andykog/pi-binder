import { rmSync } from "node:fs";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { Component } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { binderTools } from "../src/tools/index.ts";
import { makeRig, planDoc } from "./tools-helpers.ts";
import type { Rig, ToolResult } from "./tools-helpers.ts";
import { plain } from "./tui-helpers.ts";

let rig: Rig;
beforeAll(() => initTheme(undefined, false));
afterEach(() => rig && rmSync(rig.tmp, { recursive: true, force: true }));

const show = (c: Component): string => stripTerminalSequences(c.render(200).map((l) => l.trimEnd()).join("\n")).trim();

function renderer(name: string) {
  const tool = binderTools(rig.env).find((t) => t.name === name)!;
  const ctx = (args: object, extra: object = {}) =>
    ({ args, lastComponent: undefined, isError: false, expanded: false, keyHint: (_key: string, d: string) => `ctrl+o ${d}`, ...extra }) as any;
  return {
    call: (args: object) => show(tool.renderCall!(args as never, plain as never, ctx(args))),
    result: (result: Partial<ToolResult>, args: object, extra: { expanded?: boolean; isError?: boolean } = {}) =>
      show(tool.renderResult!({ content: [], details: undefined, ...result } as never, { expanded: !!extra.expanded, isPartial: false }, plain as never, ctx(args, extra))),
  };
}

describe("tool call lines", () => {
  it("summarize the arguments, also while they stream in", () => {
    rig = makeRig();
    expect(renderer("binder_write_plan").call({ markdown: "# Ship it\n\n<!--[ step 1 ]-->\n## A\n\n<!--[ step 2 ]-->\n## B" })).toBe("binder write plan Ship it · 2 steps");
    expect(renderer("binder_write_plan").call({ markdown: "# Ship" })).toBe("binder write plan Ship · 0 steps");
    expect(renderer("binder_write_plan").call({})).toBe("binder write plan");
    expect(renderer("binder_edit_plan").call({ edits: [{}, {}] })).toBe("binder edit plan 2 edits");
    expect(renderer("binder_update_step").call({ step: 3, action: "block", note: "waits for\nreview" })).toBe("binder update step step 3 → block waits for review");
    expect(renderer("binder_update_finding").call({ id: "fnd_1", action: "resolve" })).toBe("binder update finding fnd_1 → resolve");
    expect(renderer("binder_add_findings").call({ findings: [{}] })).toBe("binder add findings 1 finding");
    expect(renderer("binder_status").call({})).toBe("binder status");
  });
});

describe("tool results", () => {
  it("a plan edit shows the whole diff and what it reset, even collapsed", async () => {
    rig = makeRig();
    const long = Array.from({ length: 30 }, (_, i) => ({ n: i + 1, title: `Step ${i + 1}` }));
    const first = await rig.call("binder_write_plan", { markdown: planDoc("# Plan", long) });
    expect(first.details.view.created).toBe(true);
    // The first plan is the whole document: cut while collapsed.
    const firstShown = renderer("binder_write_plan").result(first, {});
    expect(firstShown.split("\n")).toHaveLength(13);
    expect(firstShown).toMatch(/… \(\d+ more lines, ctrl\+o to expand\)$/);

    const edits = long.map((s) => ({ old_text: `## ${s.title}\n`, new_text: `## ${s.title}!\n` }));
    const edited = await rig.call("binder_edit_plan", { edits });
    expect(edited.details.view.created).toBe(false);
    expect(edited.structuredContent.view).toBeUndefined();
    const shown = renderer("binder_edit_plan").result(edited, { edits });
    expect(shown).toContain("Steps 1–30 reset to pending: title changed");
    expect(shown).toMatch(/^-\s*\d+ ## Step 30$/m);
    expect(shown).toMatch(/^\+\s*\d+ ## Step 30!$/m);
    expect(shown).not.toContain("more lines");
  });

  it("the same plan again says no changes; a result stored before the view shows its text", async () => {
    rig = makeRig();
    const doc = planDoc("# Plan", [{ n: 1, title: "A" }]);
    await rig.call("binder_write_plan", { markdown: doc });
    const again = await rig.call("binder_write_plan", { markdown: doc });
    expect(renderer("binder_write_plan").result(again, { markdown: doc })).toBe("No changes.");
    expect(renderer("binder_edit_plan").result({ content: [{ type: "text", text: "Plan saved.\n  1 A · lines 3–4" }], details: { reset: [] } }, {})).toBe("Plan saved.");
  });

  it("a batch lists its items, collapsed to the first few", async () => {
    rig = makeRig();
    const findings = [
      { title: "Null check", body: "x can be null", severity: "P1", file: "a.ts", line: 3, source: "github", external_id: "1", author: "human:bob", url: "https://gh/1" },
      ...Array.from({ length: 6 }, (_, i) => ({ body: `Nit ${i}\n\nmore ${i}` })),
    ];
    await rig.call("binder_add_findings", { findings: findings.slice(0, 1) });
    const result = await rig.call("binder_add_findings", { findings, author: "agent:reviewer" });
    const r = renderer("binder_add_findings");
    const args = { findings, author: "agent:reviewer" };
    expect(r.result(result, args)).toBe(
      ["P1 Null check a.ts:3 · bob (gh) · already recorded", "Nit 0", "Nit 1", "Nit 2", "Nit 3", "… (2 more findings, ctrl+o to expand)"].join("\n"),
    );
    // Expanded: the body under each row (without the line that became the title), then author, step, url.
    expect(r.result(result, args, { expanded: true }).split("\n").slice(0, 6)).toEqual([
      "P1 Null check a.ts:3 · bob (gh) · already recorded",
      "  x can be null",
      "  https://gh/1",
      "Nit 0",
      "  more 0",
      "  by reviewer",
    ]);

    const verifications = [{ title: "npm test", result: "pass" }, { title: "lint", result: "fail", body: "2 errors", step: 1 }];
    await rig.call("binder_write_plan", { markdown: planDoc("", [{ n: 1, title: "A" }]) });
    const checked = await rig.call("binder_add_verifications", { verifications });
    const v = renderer("binder_add_verifications");
    expect(v.result(checked, { verifications })).toBe("✓ npm test\n✗ lint\n… (details, ctrl+o to expand)");
    expect(v.result(checked, { verifications }, { expanded: true })).toBe("✓ npm test\n✗ lint\n  2 errors\n  step 1");
  });

  it("a long body is cut under its row", async () => {
    rig = makeRig();
    const records = [{ type: "decision", title: "Use X", body: Array.from({ length: 14 }, (_, i) => `line ${i}`).join("\n") }];
    const shown = renderer("binder_add_records").result(await rig.call("binder_add_records", { records }), { records }, { expanded: true }).split("\n");
    expect(shown).toHaveLength(12);
    expect(shown.at(-1)).toBe("  … 4 more lines");
  });

  it("a status change shows the title of what it changed; an error shows its message", async () => {
    rig = makeRig();
    await rig.call("binder_write_plan", { markdown: planDoc("", [{ n: 1, title: "Store" }]) });
    const args = { step: 1, action: "start" };
    expect(renderer("binder_update_step").result(await rig.call("binder_update_step", args), args)).toBe("Store");
    // A note the call line cut shows in full when expanded.
    const note = `${"waits for the API review ".repeat(5)}\nand the second line`;
    const blocked = { step: 1, action: "block", note, commit: "abc123" };
    const result = await rig.call("binder_update_step", blocked);
    expect(renderer("binder_update_step").result(result, blocked)).toBe("Store\n… (details, ctrl+o to expand)");
    expect(renderer("binder_update_step").result(result, blocked, { expanded: true }).split("\n")).toEqual(["Store", `  ${note.split("\n")[0]!.trimEnd()}`, "  and the second line", "  commit abc123"]);
    expect(renderer("binder_update_step").result({ content: [{ type: "text", text: "step 9 is not in the plan" }] }, { step: 9 }, { isError: true })).toBe("step 9 is not in the plan");
  });

  it("read tools show the first line, all of it expanded", async () => {
    rig = makeRig();
    await rig.call("binder_write_plan", { markdown: planDoc("# Plan", [{ n: 1, title: "A" }, { n: 2, title: "B" }]) });
    const status = await rig.call("binder_status");
    expect(renderer("binder_status").result(status, {})).toBe("Plan: Plan · revision 1 · 0/2 steps done\n… (2 more lines, ctrl+o to expand)");
    expect(renderer("binder_status").result(status, {}, { expanded: true })).toContain("  2 B · pending");
  });
});
