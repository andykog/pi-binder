import { describe, expect, it } from "vitest";
import type { PlanStep } from "../src/derive.ts";
import { fromDoc, layoutDoc, toDoc } from "../src/plan-doc.ts";

const plan = (markdown: string, steps: PlanStep[]) => ({ markdown, steps });

describe("toDoc", () => {
  it("writes the plan text, then each step under its marker as a ## heading", () => {
    const doc = toDoc("# Plan\n\nText.\n", [{ n: 1, title: "One", description: "Scope." }, { n: 4, title: "Four" }]);
    expect(doc).toBe(["# Plan", "", "Text.", "", "<!--[ step 1 ]-->", "## One", "", "Scope.", "", "<!--[ step 4 ]-->", "## Four", ""].join("\n"));
  });

  it("without plan text the document starts with the steps; without steps it is the text", () => {
    expect(toDoc("", [{ n: 0, title: "Zero" }])).toBe("<!--[ step 0 ]-->\n## Zero\n");
    expect(toDoc("# Only text", [])).toBe("# Only text\n");
    expect(layoutDoc("", [])).toEqual({ text: "", lines: 0, markdown: undefined, steps: [] });
  });

  it("gives the line range of the plan text and of each step block", () => {
    const layout = layoutDoc("# Plan\n\nText.", [{ n: 1, title: "One", description: "a\nb" }, { n: 4, title: "Four" }]);
    expect(layout.markdown).toEqual({ start: 1, end: 3 });
    expect(layout.steps).toEqual([
      { n: 1, start: 5, end: 9 },
      { n: 4, start: 11, end: 12 },
    ]);
    expect(layout.lines).toBe(12);
  });
});

describe("fromDoc", () => {
  const rich: PlanStep[] = [
    { n: 1, title: "Code fences", description: "### Where\n\n```md\n<!--[ step 9 ]-->\n```\n\n- a\n  - b\n" },
    { n: 3, title: "Table", description: "  indented first line\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<!-- step 5 --> is an ordinary comment" },
    { n: 7, title: "No description" },
  ];
  const original = plan("\n# Plan\n\n> quote\n\n~~~\n<!--[ step 2 ]-->\n~~~\n", rich);
  const ok = (markdown: string, steps: PlanStep[], renumbered: { from: number; to: number; title: string }[] = []) => ({ markdown, steps, renumbered });

  it("round-trips: plan text and descriptions keep their exact stored form, markers in code fences are text", () => {
    expect(fromDoc(toDoc(original.markdown, original.steps), original)).toEqual({ ...original, renumbered: [] });
  });

  it("closes a fence that the plan text or a description leaves open, so the steps below it stay steps", () => {
    const open = plan("# Plan\n\n~~~\nunclosed\n", [
      { n: 1, title: "A", description: "Run:\n```sh\nnpm test" },
      { n: 2, title: "B", description: "```npm test``` is inline code, not a fence" },
      { n: 3, title: "C" },
    ]);
    const doc = toDoc(open.markdown, open.steps);
    expect(doc).toContain("unclosed\n~~~\n\n");
    expect(doc).toContain("npm test\n```\n\n<!--[ step 2 ]-->");
    expect(fromDoc(doc, open)).toEqual({ ...open, renumbered: [] });
    expect(fromDoc(doc.replace("# Plan", "# Plan v2"), open)).toEqual(ok("# Plan v2\n\n~~~\nunclosed\n~~~", open.steps));
  });

  it("reads edits: changed text, a new step, a removed step, a new order; a document without markers has no steps", () => {
    const doc = ["# Plan v2", "", "<!--[ step 7 ]-->", "### No description", "Now it has one.", "<!--[step 8]-->", "Plain title, no heading", "", "<!--[ step 1 ]-->", "## Code fences, renamed"].join("\r\n");
    expect(fromDoc(doc, original)).toEqual(
      ok("# Plan v2", [
        { n: 7, title: "No description", description: "Now it has one." },
        { n: 8, title: "Plain title, no heading" },
        { n: 1, title: "Code fences, renamed" },
      ]),
    );
    expect(fromDoc("# Just text\n", original)).toEqual(ok("# Just text", []));
    // the old marker for a new step is text now
    expect(fromDoc("<!--[ step 1 ]-->\nA\n<!--[ step ]-->", original)).toEqual(ok("", [{ n: 1, title: "A", description: "<!--[ step ]-->" }]));
  });

  it("gives a number used twice to the step that has the current title, and a free number to the other", () => {
    const current = plan("", [{ n: 2, title: "Copy plan" }, { n: 9, title: "Old" }]);
    // the copy comes first: the step with the current title keeps 2
    expect(fromDoc("<!--[ step 2 ]-->\nDocs\n<!--[ step 2 ]-->\n## Copy plan\n<!--[ step 3 ]-->\nThree", current)).toEqual(
      ok("", [{ n: 10, title: "Docs" }, { n: 2, title: "Copy plan" }, { n: 3, title: "Three" }], [{ from: 2, to: 10, title: "Docs" }]),
    );
    // no step has the current title: the first keeps it
    expect(fromDoc("<!--[ step 5 ]-->\nA\n<!--[ step 5 ]-->\nB\n<!--[ step 5 ]-->\nC", plan("", []))).toEqual(
      ok("", [{ n: 5, title: "A" }, { n: 6, title: "B" }, { n: 7, title: "C" }], [{ from: 5, to: 6, title: "B" }, { from: 5, to: 7, title: "C" }]),
    );
  });

  it("says what is wrong, with the line", () => {
    const current = plan("", []);
    expect(fromDoc("<!--[ step 1 ]-->\n\n<!--[ step 2 ]-->\nB", current)).toEqual({ error: "line 1: the step has no title; write it on the line after the marker" });
    expect(fromDoc("# Plan\n\n```sh\nnpm test\n\n<!--[ step 1 ]-->\nA", current)).toEqual({
      error: "line 3: this code fence is never closed, so the step markers below it would be read as text; close it",
    });
    // an unclosed fence with no marker below it is just text
    expect(fromDoc("# Plan\n\n```sh\nnpm test", current)).toEqual(ok("# Plan\n\n```sh\nnpm test", []));
  });
});
