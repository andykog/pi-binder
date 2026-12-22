import { beforeEach, describe, expect, it } from "vitest";
import { makeTempDir } from "./helpers.ts";
import { ev, goTo, KEYS, longEvents, makeViewer, sampleEvents, writeBinder } from "./tui-helpers.ts";

let dir: string;
beforeEach(() => {
  dir = makeTempDir();
  writeBinder(dir, "root-1", sampleEvents());
});

const binder = (rows = 60) => makeViewer(dir, { view: "binder", rootId: "root-1" }, { rows, currentRootId: "root-1" });
const footer = (v: ReturnType<typeof binder>) => v.render(100).at(-2)!.replace(/[│ ]+$/, "").replace(/^│ /, "");

describe("selection", () => {
  it("opens at the end with the newest entry selected", () => {
    const v = binder();
    expect(v.selected()).toContain("Check: TUI at 120 columns"); // the entry, not the artifact row under it
    expect(v.text()).toContain("tui.png"); // the view is at the end
  });

  it("↑ / ↓ move the selection and stop at the ends", () => {
    const v = binder();
    v.press(KEYS.down, KEYS.down);
    expect(v.selected()).toContain("tui.png");
    v.press(KEYS.up);
    expect(v.selected()).toContain("Check: TUI at 120 columns");
    v.press(KEYS.up);
    expect(v.selected()).toContain("Note: try a lock file");
    for (let i = 0; i < 40; i++) v.press(KEYS.up);
    expect(v.selected()).toContain("Branch: feat/binder-store"); // the first entry: the day separator is not a row
    v.press(KEYS.up);
    expect(v.selected()).toContain("Branch: feat/binder-store");
  });

  it("Enter opens and collapses an entry that has more to show, and does nothing on one that has not", () => {
    const v = binder();
    goTo(v, "Check: npm test");
    expect(v.selected()).toContain("▸");
    v.press(KEYS.enter);
    expect(v.selected()).toContain("▾ ✓ Check: npm test");
    expect(v.text()).toContain("52 tests passed");
    expect(v.text()).toContain("→ step 1 Store and tools");
    v.press(KEYS.enter);
    expect(v.selected()).toContain("▸ ✓ Check: npm test");
    expect(v.text()).not.toContain("52 tests passed");

    goTo(v, "Step 1 started");
    const before = v.text();
    v.press(KEYS.enter);
    expect(v.text()).toBe(before);
  });

  it("keeps artifact rows under a collapsed entry, and opens them in place", () => {
    const v = binder();
    goTo(v, "test-output.txt");
    expect(v.text()).toContain("▸ ❏ test-output.txt · Full test log");
    v.press(KEYS.enter);
    expect(v.text()).toContain("│ 3 KB");
    v.press(KEYS.enter);
    expect(v.text()).not.toContain("│ 3 KB");
  });

  it("[ and ] jump to the previous and next row at the same level, past open content", () => {
    const v = binder();
    goTo(v, "Check: npm test");
    v.press(KEYS.enter); // open: a link row and the artifact row now sit between this entry and the next
    v.press("]");
    expect(v.selected()).toContain("Finding: Race in manifest create");
    v.press("[");
    expect(v.selected()).toContain("Check: npm test");
    v.press("[", "[");
    expect(v.selected()).toContain("Step 1 started"); // the entries before it are siblings too
    // inside the open entry: siblings are the link row and the artifact row
    goTo(v, "Check: npm test");
    v.press(KEYS.down);
    expect(v.selected()).toContain("→ step 1 Store and tools");
    v.press("]");
    expect(v.selected()).toContain("test-output.txt");
    v.press("]");
    expect(v.selected()).toContain("test-output.txt"); // stops at the last one
    v.press("[", "[");
    expect(v.selected()).toContain("→ step 1 Store and tools");
  });

  it("p jumps from a row inside an open item to the item, and the footer offers it there only", () => {
    const v = binder();
    goTo(v, "Check: npm test");
    expect(footer(v)).not.toContain("p parent");
    v.press(KEYS.enter, KEYS.down);
    expect(footer(v)).toContain("p parent");
    v.press("p");
    expect(v.selected()).toContain("Check: npm test");
    v.press("p");
    expect(v.selected()).toContain("Check: npm test"); // a top-level row has no parent
  });

  it("shows only the keys that work on the selected row", () => {
    const v = binder();
    goTo(v, "Step 1 started");
    expect(footer(v)).toBe("↑↓ move · e editor · t telemetry · l binders");
    goTo(v, "Check: npm test");
    expect(footer(v)).toBe("↑↓ move · Space open · e editor · t telemetry · l binders");
    v.press(KEYS.enter);
    expect(footer(v)).toBe("↑↓ move · Space collapse · e editor · t telemetry · l binders");
    v.press(KEYS.down);
    expect(footer(v)).toBe("↑↓ move · Enter go to step · p parent");
    goTo(v, "test-output.txt");
    expect(footer(v)).toBe("↑↓ move · Space first lines · e editor · o open · r reveal · y copy path · p parent");
  });

  it("Enter on a link goes to its target, and ← comes back to the link", () => {
    const v = binder();
    goTo(v, "Resolved finding");
    v.press(KEYS.enter, KEYS.down);
    expect(v.selected()).toContain("→ finding: Race in manifest create");
    expect(footer(v)).toBe("↑↓ move · Enter go to finding · p parent");
    v.press(KEYS.enter);
    expect(v.selected()).toContain("▾ ⚑ Finding: Race in manifest create");
    expect(footer(v)).toBe("← back · ↑↓ move · Space collapse · e editor · t telemetry · l binders");
    v.press(KEYS.left);
    expect(v.selected()).toContain("→ finding: Race in manifest create");
    expect(v.done).not.toHaveBeenCalled();
  });

  it("keeps an open entry open when the file changes (the selection follows the key)", () => {
    const v = binder();
    goTo(v, "Check: npm test");
    v.press(KEYS.enter);
    writeBinder(dir, "root-1", [...sampleEvents(), ev("note", { title: "Added later", ts: "2025-12-18T08:00:00.000Z" })]);
    v.press(KEYS.up, KEYS.down); // any key reads the files again
    expect(v.text()).toContain("Note: Added later");
    expect(v.text()).toContain("52 tests passed");
  });
});

describe("tabs and closing", () => {
  it("Tab, Shift+Tab and the digit keys switch tabs; the counts show in the tab bar", () => {
    const v = binder();
    const bar = () => v.bar();
    expect(bar()).toContain("[Timeline]");
    expect(bar()).toContain("Steps (1/4)");
    expect(bar()).toContain("Findings (1)");
    expect(bar()).toContain("Artifacts (3)");
    v.press(KEYS.tab);
    expect(bar()).toContain("[Plan]");
    v.press(KEYS.tab, KEYS.tab, KEYS.tab);
    expect(bar()).toContain("[Records (3)]");
    v.press(KEYS.tab);
    expect(bar()).toContain("[Artifacts (3)]");
    v.press(KEYS.tab);
    expect(bar()).toContain("[Timeline]");
    v.press(KEYS.shiftTab);
    expect(bar()).toContain("[Artifacts (3)]");
    v.press("3");
    expect(bar()).toContain("[Steps (1/4)]");
    v.press("5");
    expect(bar()).toContain("[Records");
  });

  it("Esc closes the overlay; ctrl+d scrolls and does not close it", () => {
    const v = binder();
    v.press(KEYS.ctrlD, KEYS.ctrlU, KEYS.ctrlF, KEYS.ctrlB);
    expect(v.done).not.toHaveBeenCalled();
    v.press(KEYS.escape);
    expect(v.done).toHaveBeenCalledTimes(1);
  });
});

describe("scrolling", () => {
  /** 14 body lines: the Timeline has 24 lines, so it scrolls. */
  const small = () => {
    const v = makeViewer(dir, { view: "binder", rootId: "root-1" }, { rows: 20 });
    v.render(); // Pi renders before it sends keys
    return v;
  };
  const firstBodyLine = (v: ReturnType<typeof small>) => v.render(80)[3]!;

  it("opens at the end and keeps the selection in view", () => {
    const v = small();
    expect(v.text()).toContain("tui.png");
    expect(v.text()).not.toContain("Tue 16 Dec");
    expect(v.render(80)).toHaveLength(18);
    for (let i = 0; i < 25; i++) {
      v.press(KEYS.up);
      expect(v.selected(), `after ${i + 1} presses`).toBeDefined();
    }
    expect(v.text()).toContain("Tue 16 Dec"); // the separator above the first entry comes into view with it
    for (let i = 0; i < 30; i++) {
      v.press(KEYS.down);
      expect(v.selected()).toBeDefined();
    }
    expect(v.selected()).toContain("tui.png");
  });

  it("g and G go to the top and the bottom, and select the first and the last row", () => {
    const v = small();
    v.press("g");
    expect(v.text()).toContain("Tue 16 Dec");
    expect(v.selected()).toContain("Branch: feat/binder-store");
    v.press("G");
    expect(v.selected()).toContain("tui.png");
    expect(v.text()).toContain("tui.png");
  });

  it("the selection follows the page keys: the first row on show when going up, the last when going down", () => {
    const v = small();
    const rowsOnShow = () => v.render(80).slice(3, -3);
    const isOnShow = () => rowsOnShow().some((l) => l.includes("▌"));
    expect(isOnShow()).toBe(true);
    for (const key of [KEYS.ctrlB, KEYS.pageUp, KEYS.ctrlU]) {
      v.press(key);
      expect(isOnShow(), `after ${JSON.stringify(key)}`).toBe(true);
    }
    // going up from the bottom: the selected row is the first one on show (after the day separator, if one is there)
    v.press("G", KEYS.ctrlB);
    const first = rowsOnShow().find((l) => !l.includes("──") && l.replace(/[│ ]/g, "") !== "")!;
    expect(v.selected()).toBe(first.replace(/^│ /, "│▌"));
    v.press("g", KEYS.ctrlF);
    expect(isOnShow()).toBe(true);
    const lastRow = rowsOnShow().filter((l) => l.replace(/[│ ]/g, "") !== "").at(-1)!;
    expect(v.selected()).toBe(lastRow.replace(/^│ /, "│▌"));
    // the footer and Enter are about the row on show
    v.press(KEYS.enter);
    expect(isOnShow()).toBe(true);
  });

  it("pages with ctrl+f / PageDown and ctrl+b / PageUp, and half pages with ctrl+d / ctrl+u", () => {
    const v = small();
    v.press("g");
    const top = firstBodyLine(v);
    v.press(KEYS.ctrlF);
    const afterPage = firstBodyLine(v);
    expect(afterPage).not.toBe(top);
    v.press(KEYS.ctrlB);
    expect(firstBodyLine(v)).toBe(top);

    v.press(KEYS.pageDown);
    expect(firstBodyLine(v)).toBe(afterPage);
    v.press(KEYS.pageUp);
    expect(firstBodyLine(v)).toBe(top);
    v.press(KEYS.pageDown);
    expect(firstBodyLine(v)).toBe(afterPage);
    v.press("g");

    v.press(KEYS.ctrlD);
    const half = firstBodyLine(v);
    expect(half).not.toBe(top);
    expect(half).not.toBe(afterPage);
    v.press(KEYS.ctrlU);
    expect(firstBodyLine(v)).toBe(top);
  });

  it("does not scroll past the ends", () => {
    const v = small();
    v.press("G");
    const bottom = v.render(80);
    v.press(KEYS.ctrlF, KEYS.pageDown);
    expect(v.render(80)).toEqual(bottom);
    v.press("g", KEYS.ctrlB, KEYS.pageUp);
    expect(firstBodyLine(v)).toContain("Tue 16 Dec");
  });

  it("shows a scrollbar in the right border that moves from the top to the bottom, only when the content is taller", () => {
    const bar = (v: ReturnType<typeof small>) => v.render(80).slice(3, -3).map((l) => l.at(-1)).join("");
    const v = small();
    v.press("g");
    expect(bar(v)).toMatch(/^┃{2,}│+$/);
    v.press(KEYS.ctrlD);
    expect(bar(v)).toMatch(/^│+┃{2,}│*$/);
    v.press("G");
    expect(bar(v)).toMatch(/^│+┃{2,}$/);
    expect(bar(binder())).toMatch(/^│+$/); // all of the content fits
  });

  it("scrolls the list with the page keys and g / G, also while typing a filter", () => {
    for (let i = 0; i < 12; i++) writeBinder(dir, `b-${i}`, [ev("meta", { key: "branch", value: `branch-${i}` })], { started_at: `2025-11-${String(10 + i)}T09:00:00.000Z` });
    const v = makeViewer(dir, { view: "list" }, { rows: 14 });
    v.render();
    expect(v.text()).toContain("pi-binder");
    v.press(KEYS.pageDown);
    expect(v.text()).not.toContain("DATE"); // header line scrolled away
    v.press("g");
    expect(v.text()).toContain("DATE");
    v.press("/", "g");
    expect(v.text()).toContain("Filter: g▏");
  });
});

describe("binder list and binders", () => {
  beforeEach(() => {
    writeBinder(dir, "root-2", [ev("meta", { key: "branch", value: "main" }), ev("note", { title: "Other binder note" })], { repo_name: "other", started_at: "2025-12-10T09:00:00.000Z" });
  });

  it("l opens the list from the binder, Enter opens another binder, l and Esc come back to it", () => {
    const v = binder();
    goTo(v, "Check: npm test");
    v.press("l");
    expect(v.viewer.current).toBe("list");
    expect(v.text()).toContain("pi-binder · binders");
    v.press(KEYS.down); // the current binder is first
    expect(v.selected()).toContain("other");
    v.press(KEYS.enter);
    expect(v.viewer.current).toBe("binder");
    expect(v.text()).toContain("Note: Other binder note");

    v.press("l");
    v.press(KEYS.escape); // back to the binder you came from: the other one
    expect(v.text()).toContain("Note: Other binder note");
    expect(v.done).not.toHaveBeenCalled();
  });

  it("Esc in the list goes back to the same binder, with its selection", () => {
    const v = binder();
    goTo(v, "Check: npm test");
    v.press("l", KEYS.escape);
    expect(v.viewer.current).toBe("binder");
    expect(v.selected()).toContain("Check: npm test");
    expect(v.done).not.toHaveBeenCalled();
  });

  it("Esc in a list that was opened first closes the overlay", () => {
    const v = makeViewer(dir, { view: "list", notice: "This session has no binder yet." });
    v.press(KEYS.escape);
    expect(v.done).toHaveBeenCalledTimes(1);
  });

  it("/ filters the list, Backspace edits, Enter keeps the filter, Esc clears it before it goes back", () => {
    const v = makeViewer(dir, { view: "list" }, { currentRootId: "root-1" });
    expect(v.text()).toContain("Filter: / to filter by repo, branch, PR or title");
    v.press("/");
    expect(v.text()).toMatch(/Filter: ▏ +│/); // typing: no hint text
    v.press("o", "t", "h");
    expect(v.text()).toContain("Filter: oth▏");
    expect(v.text()).toContain("other");
    expect(v.text()).not.toContain("pi-binder extension");
    v.press(KEYS.backspace, KEYS.backspace, KEYS.backspace);
    expect(v.text()).toContain("pi-binder extension");
    v.press("#", "7", KEYS.enter);
    expect(v.text()).toContain("Filter: #7 ");
    expect(v.text()).toContain("pi-binder extension");
    expect(v.text()).not.toContain("other");
    v.press(KEYS.escape);
    expect(v.text()).toContain("other");
    expect(v.done).not.toHaveBeenCalled();
    v.press(KEYS.enter);
    expect(v.viewer.current).toBe("binder");
  });

  it("Enter in the list opens the selected binder on its Timeline", () => {
    const v = makeViewer(dir, { view: "list" }, { currentRootId: "root-1" });
    v.press(KEYS.enter);
    expect(v.viewer.current).toBe("binder");
    expect(v.bar()).toContain("[Timeline]");
  });

  it("falls back to the list when the binder does not exist", () => {
    const v = makeViewer(dir, { view: "binder", rootId: "missing" });
    expect(v.viewer.current).toBe("list");
    expect(v.text()).toContain("That binder was not found.");
  });
});

describe("long content", () => {
  it("shows a wrapped title on several lines and selects it as one row", () => {
    writeBinder(dir, "root-9", longEvents());
    const v = makeViewer(dir, { view: "binder", rootId: "root-9" }, { rows: 40 });
    goTo(v, "The reviewer found");
    v.press(KEYS.enter);
    const lines = v.render(80).filter((l) => l.includes("▌"));
    expect(lines).toHaveLength(3);
    v.press(KEYS.down);
    expect(v.selected()).toContain("▸ 47 more lines");
  });
});
