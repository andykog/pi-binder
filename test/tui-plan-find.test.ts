import { initTheme } from "@earendil-works/pi-coding-agent";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { findMatches } from "../src/tui/plan-find.ts";
import type { Palette } from "../src/tui/style.ts";
import { makeTempDir } from "./helpers.ts";
import { at, ev, KEYS, makeViewer, plain, writeBinder } from "./tui-helpers.ts";

let dir: string;
beforeAll(() => initTheme(undefined, false));
beforeEach(() => {
  dir = makeTempDir();
});

describe("findMatches", () => {
  it("ignores case and styling, and takes the query as plain text", () => {
    expect(findMatches(["a \x1b[1mFo\x1b[22mo foo", "f.o"], "foo")).toEqual([[{ line: 0, start: 2, end: 5 }], [{ line: 0, start: 6, end: 9 }]]);
    expect(findMatches(["foo", "", "f.o"], "f.o")).toEqual([[{ line: 2, start: 0, end: 3 }]]);
    expect(findMatches(["foo"], "  ")).toEqual([]);
  });

  it("finds a phrase that wraps, without the indent, and counts wide characters as two columns", () => {
    expect(findMatches(["  copy the", "    plan now"], "the plan")).toEqual([[{ line: 0, start: 7, end: 10 }, { line: 1, start: 4, end: 8 }]]);
    expect(findMatches(["日本 plan"], "plan")).toEqual([[{ line: 0, start: 5, end: 9 }]]);
  });
});

describe("search in the plan with /", () => {
  /** Marks as `{match}`, the current one as `{*match*}`. */
  const marks: Palette = {
    fg: (_color, text) => text,
    bg: (color, text) => (color === "searchMatchBg" ? `{${text}}` : text),
    bold: plain.bold,
  };
  const filler = (name: string) => Array.from({ length: 30 }, (_, i) => `${name} line ${i + 1}.`).join("\n\n");
  const write = () =>
    writeBinder(dir, "long", [
      ev("plan", {
        ...at("09:00"),
        markdown: `# Long plan\n\nThe needle is here.\n\n${filler("Intro")}`,
        steps: [
          { n: 1, title: "First", description: `${filler("First")}\n\nA **Needle** and a needle.` },
          { n: 2, title: "Second", description: filler("Second") },
        ],
        reset: [],
      }),
    ]);
  const open = () => {
    write();
    const v = makeViewer(dir, { view: "binder", rootId: "long" }, { rows: 24, currentRootId: "long", palette: marks });
    v.press("2");
    v.render(); // measures the text
    return v;
  };
  type V = ReturnType<typeof open>;
  /** The screen with the current match as `{*match*}`. */
  const screen = (v: V) => v.render().join("\n").replace(/\x1b\[7m\{(.*?)\}\x1b\[27m/g, "{*$1*}");
  const footer = (v: V) => v.render(120).at(-2)!.replace(/[│ ]+$/, "").replace(/^│ /, "");

  it("marks the matches as you type and shows the count; Enter keeps them; n and N go around", () => {
    const v = open();
    v.press("/", ..."needle");
    expect(screen(v)).toContain("The {*needle*} is here.");
    expect(v.bar()).toContain("Search: needle▏  1/3");
    expect(footer(v)).toBe("↑↓ previous / next match · Enter keep · Esc cancel");
    v.press(KEYS.enter, "n");
    expect(screen(v)).toContain("A {*Needle*} and a {needle}.");
    expect(v.bar()).toContain("[Plan]");
    expect(footer(v)).toContain("n next (2/3) · N previous");
    v.press("n");
    expect(screen(v)).toContain("A {Needle} and a {*needle*}.");
    v.press("n");
    expect(screen(v)).toContain("The {*needle*} is here.");
    v.press("N", "N");
    expect(screen(v)).toContain("A {*Needle*} and a {needle}.");
  });

  it("selects the row of the match without scrolling away from it, and starts from where you are", () => {
    const v = open();
    for (let i = 0; i < 3; i++) v.press(KEYS.ctrlF), v.render();
    v.press("/", ..."needle", KEYS.enter);
    expect(screen(v)).toContain("A {*Needle*} and a");
    v.press(KEYS.space); // the step of the match is the selected row: it collapses
    expect(screen(v)).toMatch(/▌ ▸ . 1 First/);
    expect(footer(v)).toContain("(1/1)");
  });

  it("↑ and ↓ move between the matches while typing; letters such as n and q are typed", () => {
    const v = open();
    v.press("/", ..."needle", KEYS.down);
    expect(screen(v)).toContain("A {*Needle*} and a {needle}.");
    v.press(KEYS.up);
    expect(screen(v)).toContain("The {*needle*} is here.");
    v.press("n", "q");
    v.render();
    expect(v.bar()).toContain("Search: needlenq▏  no matches");
    v.press(KEYS.backspace, KEYS.backspace);
    v.render();
    expect(v.bar()).toContain("Search: needle▏  1/3");
    v.press(..."needle".split("").map(() => KEYS.backspace), KEYS.enter);
    expect(footer(v)).not.toContain("next"); // an empty search is no search
  });

  it("Esc while typing goes back to where / was pressed; after Enter it only removes the marks", () => {
    const v = open();
    v.press(KEYS.ctrlD);
    const before = v.text();
    v.press("/", ..."a needle");
    expect(v.text()).not.toBe(before);
    v.press(KEYS.escape);
    expect(v.text()).toBe(before);

    v.press("/", ..."a needle", KEYS.enter);
    expect(screen(v)).toContain("{*A Needle*} and {a needle}.");
    expect(footer(v)).toContain("Esc clear search");
    v.press(KEYS.escape);
    expect(screen(v)).toContain("Needle and a needle.");
    expect(screen(v)).not.toContain("{");
    expect(v.done).not.toHaveBeenCalled();
    v.press(KEYS.escape);
    expect(v.done).toHaveBeenCalled();
  });

  it("opens a collapsed step that has a match; Esc while typing collapses it again, Enter keeps it open", () => {
    const v = open();
    v.press(KEYS.space, KEYS.down, KEYS.space, KEYS.down, KEYS.space);
    const collapsed = v.text();
    expect(collapsed).toMatch(/▸ . 1 First/);
    v.press("/", ..."and a needle");
    expect(screen(v)).toContain("Needle {*and a needle*}.");
    expect(v.text()).not.toMatch(/▾ . Long plan/);
    v.press(KEYS.escape);
    expect(v.text()).toBe(collapsed);
    v.press("/", ..."and a needle", KEYS.enter);
    v.render(); // goes to the match
    v.press(KEYS.escape);
    expect(v.text()).toContain("Needle and a needle.");
  });

  it("keeps the search when you leave the tab, and follows a changed plan", () => {
    const v = open();
    v.press("/", ..."needle", KEYS.enter, "N");
    expect(footer(v)).toContain("(3/3)");
    v.press("1", "2");
    expect(footer(v)).toContain("(3/3)");
    writeBinder(dir, "long", [ev("plan", { ...at("09:00"), markdown: "# Long plan\n\nOne needle.", steps: [], reset: [] })]);
    v.viewer.poll();
    expect(screen(v)).toContain("One {*needle*}.");
    expect(footer(v)).toContain("(1/1)");
  });

  it("keeps the styles of the text around a match", () => {
    write();
    const color: Palette = { fg: (_c, t) => `\x1b[33m${t}\x1b[39m`, bg: (_c, t) => `\x1b[44m${t}\x1b[49m`, bold: (t) => `\x1b[1m${t}\x1b[22m` };
    const v = makeViewer(dir, { view: "binder", rootId: "long" }, { rows: 24, currentRootId: "long", palette: color });
    v.press("2", "/", ..."long");
    const row = v.render().find((l) => l.includes("▌"))!;
    // After the mark, the background of the selected row is on again.
    const after = row.slice(row.indexOf("\x1b[27m"));
    expect(after).toMatch(/\x1b\[44m(\x1b\[[0-9;]*m)* plan/);
  });
});
