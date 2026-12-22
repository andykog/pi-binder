import { appendFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { initTheme } from "@earendil-works/pi-coding-agent";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTempDir } from "./helpers.ts";
import { at, ev, goTo, KEYS, makeViewer, writeBinder, writeTabBinder } from "./tui-helpers.ts";

let dir: string;
beforeAll(() => initTheme(undefined, false));
beforeEach(() => {
  dir = makeTempDir();
  writeTabBinder(dir);
});
afterEach(() => vi.useRealTimers());

const open = (rows = 40, options: Parameters<typeof makeViewer>[2] = {}) => makeViewer(dir, { view: "binder", rootId: "tabs" }, { rows, currentRootId: "tabs", ...options });
type V = ReturnType<typeof open>;

/** A mouse event at overlay coordinates (the overlay's top-left corner is 0,0). */
const mouse = (type: TuiMouseEvent["type"], x: number, y: number, extra: Partial<TuiMouseEvent> = {}): TuiMouseEvent => ({
  type,
  button: type === "wheel" || type === "move" ? "none" : "left",
  x,
  y,
  screenX: x + 5,
  screenY: y + 2,
  width: 80,
  height: 40,
  shift: false,
  alt: false,
  ctrl: false,
  ...extra,
});
const click = (v: V, x: number, y: number) => v.viewer.handleMouse(mouse("click", x, y));
const lines = (v: V) => v.text(80).split("\n");
/** The line index and column of the first line that contains `needle`. */
function find(v: V, needle: string): { x: number; y: number } {
  const all = lines(v);
  const y = all.findIndex((l) => l.includes(needle));
  if (y < 0) throw new Error(`no line with "${needle}"`);
  return { x: all[y]!.indexOf(needle), y };
}
const status = (v: V) => lines(v).at(-3)!;

describe("mouse wheel", () => {
  it("scrolls the body, up and down, and the selection follows the view", () => {
    const v = open(20);
    const before = v.text();
    const result = v.viewer.handleMouse(mouse("wheel", 10, 8, { wheelDelta: -3 }));
    expect(result).toEqual({ handled: true });
    expect(v.text()).not.toBe(before);
    const up = v.text();
    v.viewer.handleMouse(mouse("wheel", 10, 8, { wheelDelta: 3 }));
    expect(v.text()).not.toBe(up);
    expect(v.selected()).toBeDefined(); // never left on a row that is out of view
  });

  it("scrolls the Plan tab", () => {
    const v = open(14);
    v.press("2");
    const before = v.text();
    v.viewer.handleMouse(mouse("wheel", 10, 6, { wheelDelta: 4 }));
    expect(v.text()).not.toBe(before);
  });

  it("is left to Pi outside the body", () => {
    const v = open(20);
    lines(v);
    expect(v.viewer.handleMouse(mouse("wheel", 10, 1, { wheelDelta: 3 }))).toBeUndefined(); // the tabs
    expect(v.viewer.handleMouse(mouse("wheel", 10, 0, { wheelDelta: 3 }))).toBeUndefined(); // the border
  });
});

describe("clicks", () => {
  it("a click on a tab shows it", () => {
    const v = open();
    const { x, y } = find(v, "Findings");
    expect(click(v, x + 2, y)).toEqual({ handled: true });
    expect(v.bar(80)).toContain("[Findings (4)]");
    const plan = find(v, "Plan");
    click(v, plan.x, plan.y);
    expect(v.bar(80)).toContain("[Plan]");
    expect(v.text()).toContain("revision 2 of 2");
  });

  // An 80-column terminal gives the overlay 72 columns: everything just fits; then the gaps shrink, then the counts go.
  for (const [width, bar] of [
    [72, "[Timeline]  Plan  Steps (1/5)  Findings (4)  Records (2)  Artifacts (2)"],
    [70, "[Timeline] Plan Steps (1/5) Findings (4) Records (2) Artifacts (2)"],
    [64, "[Timeline]  Plan  Steps  Findings  Records  Artifacts"],
  ] as const) {
    it(`a click finds every tab in a bar of ${width} columns, which shows all of them`, () => {
      const v = open();
      const row = () => v.text(width).split("\n")[1]!;
      expect(v.bar(width)).toBe(` ${bar}`);
      expect(row()).toContain(bar.replace(/[[\]]/g, "")); // nothing is cut off
      for (const label of ["Plan", "Steps", "Findings", "Records", "Artifacts", "Timeline"]) {
        click(v, row().indexOf(label), 1);
        expect(v.bar(width)).toContain(`[${label}`);
        click(v, row().indexOf("Plan"), 1);
        click(v, row().indexOf(label) + label.length - 1, 1);
        expect(v.bar(width)).toContain(`[${label}`);
      }
    });
  }

  it("a click on a footer hint presses its key", () => {
    const v = open();
    v.press("2");
    const { x, y } = find(v, "d plan edits");
    click(v, x, y);
    expect(v.text()).toContain("Plan edits · revision 2 of 2");
    // - older and = newer in Plan edits
    const older = find(v, "- older");
    click(v, older.x, older.y);
    expect(v.text()).toContain("Plan edits · revision 1 of 2");
    const newer = find(v, "= newer");
    click(v, newer.x + 2, newer.y);
    expect(v.text()).toContain("Plan edits · revision 2 of 2");
    const back = find(v, "Esc close");
    click(v, back.x, back.y);
    expect(v.text()).not.toContain("Plan edits ·");
  });

  it("a click on the Space hint opens and collapses the row; a click on ← back goes back", () => {
    const v = open();
    v.press("3");
    goTo(v, "Copy plan");
    const space = find(v, "Space open");
    click(v, space.x, space.y);
    expect(v.selected()).toContain("▾");
    expect(v.text()).toContain("Copy steps and their statuses");
    const collapse = find(v, "Space collapse");
    click(v, collapse.x, collapse.y);
    expect(v.selected()).toContain("▸");

    v.press("1");
    goTo(v, "Finding: Copy drops");
    v.press(KEYS.enter);
    goTo(v, "→ step 2 Copy plan");
    v.press(KEYS.enter);
    expect(v.bar(80)).toContain("[Steps");
    const back = find(v, "← back");
    click(v, back.x, back.y);
    expect(v.bar(80)).toContain("[Timeline]");
    expect(v.selected()).toContain("→ step 2 Copy plan");
    const forward = find(v, "→ forward");
    click(v, forward.x, forward.y);
    expect(v.bar(80)).toContain("[Steps");
  });

  it("a click on a footer hint that is not a key (↑↓) does nothing", () => {
    const v = open();
    const { x, y } = find(v, "↑↓ move");
    const before = v.text();
    expect(click(v, x, y)).toEqual({ handled: true });
    expect(v.text()).toBe(before);
  });

  it("a click on a row selects it and is Enter at once: it opens; a second click collapses it", () => {
    const v = open(60);
    v.press("3");
    const step = find(v, "Copy plan");
    click(v, step.x, step.y);
    expect(v.selected()).toContain("Copy plan");
    expect(v.selected()).toContain("▾");
    expect(v.text()).toContain("Copy steps and their statuses");
    click(v, step.x, step.y);
    expect(v.selected()).toContain("▸");
    const other = find(v, "Session lookup");
    click(v, other.x, other.y);
    expect(v.selected()).toContain("Session lookup");
    expect(v.selected()).toContain("▾");
  });

  it("a click on a link is Enter at once", () => {
    const v = open(60);
    v.press("3");
    goTo(v, "Copy plan");
    v.press(KEYS.enter);
    goTo(v, "Finding: Copy drops");
    v.press(KEYS.enter);
    const link = find(v, "→ src/plan.ts:312");
    // not selected yet; the click selects and follows: the file does not exist, so the status says so
    click(v, link.x, link.y);
    expect(status(v)).toContain("File not found");
    expect(v.selected()).toContain("→ src/plan.ts:312");
    v.press("4");
  });

  it("a click on a link to an event goes there", () => {
    const v = open(60);
    v.press("6");
    goTo(v, "diff-view.png");
    v.press(KEYS.enter);
    const link = find(v, "→ Deviation");
    click(v, link.x, link.y);
    expect(v.bar(80)).toContain("[Records");
    expect(v.selected()).toContain("Deviation: Pi's diff helpers");
  });

  it("a click that follows a link out of a tab while a search or filter is on leaves that mode (no crash on the Plan tab)", () => {
    for (const mode of ["/", "f"]) {
      const v = open(60);
      v.press(mode);
      if (mode === "/") v.press(..."plan");
      const row = find(v, "Plan revision 1");
      click(v, row.x, row.y); // selects and opens
      const link = find(v, "→ plan edits, revision 1");
      click(v, link.x, link.y);
      expect(() => v.render(80)).not.toThrow();
      expect(v.bar(80)).toContain("[Plan]"); // the tab bar, not a search or filter box
      expect(v.text()).toContain("Plan edits · revision 1 of 2");
      v.press("x"); // a key is a key again, not text for the search
      expect(v.bar(80)).toContain("[Plan]");
    }
  });

  it("a click on a step link leaves the search too: typing does not go into the Steps tab's search", () => {
    const v = open(60);
    v.press("4", "/");
    goTo(v, "Finding: Copy drops");
    const row = find(v, "Finding: Copy drops");
    click(v, row.x, row.y); // the selected row: opens
    const link = find(v, "→ step 2 Copy plan");
    click(v, link.x, link.y);
    expect(v.bar(80)).toContain("[Steps");
    v.press("z");
    expect(v.text()).not.toContain("Search");
    expect(v.text()).not.toContain('search "z"');
  });

  it("a click on the content of an open item selects the item and does not collapse it", () => {
    const v = open(60);
    v.press("3");
    goTo(v, "Copy plan");
    v.press(KEYS.enter);
    const body = find(v, "Copy steps and their statuses");
    click(v, body.x, body.y);
    expect(v.selected()).toContain("▾ ");
    expect(v.selected()).toContain("Copy plan");
  });

  it("a click on a `▸ N more lines` row shows them", () => {
    const v = open(60);
    v.press("6");
    goTo(v, "test-output.txt");
    v.press(KEYS.enter);
    const more = find(v, "▸ 10 more lines");
    click(v, more.x, more.y);
    expect(v.text()).toContain("test line 20");
  });

  it("a click in the list selects a binder and opens the selected one", () => {
    writeBinder(dir, "second", [ev("meta", { ...at("09:00"), key: "branch", value: "main" })], { repo_name: "second", started_at: "2025-12-10T09:00:00.000Z" });
    const v = makeViewer(dir, { view: "list" }, { rows: 30, currentRootId: "tabs" });
    const row = find(v, "second");
    click(v, row.x, row.y);
    expect(v.viewer.current).toBe("list");
    expect(v.selected()).toContain("second");
    click(v, row.x, row.y);
    expect(v.viewer.current).toBe("binder");
    expect(v.text()).toContain("second · main");
  });

  it("leaves presses, drags, other buttons and the border to Pi", () => {
    const v = open();
    lines(v);
    const row = find(v, "Step 1");
    expect(v.viewer.handleMouse(mouse("press", row.x, row.y))).toBeUndefined();
    expect(v.viewer.handleMouse(mouse("drag", row.x, row.y))).toBeUndefined();
    expect(v.viewer.handleMouse(mouse("release", row.x, row.y))).toBeUndefined();
    expect(v.viewer.handleMouse(mouse("click", row.x, row.y, { button: "right" }))).toBeUndefined();
    expect(v.viewer.handleMouse(mouse("click", 3, 0))).toBeUndefined(); // the top border
    expect(v.viewer.handleMouse(mouse("click", 3, lines(v).length - 1))).toBeUndefined(); // the bottom border
  });
});

describe("watching events.jsonl", () => {
  const bump = () => {
    const file = join(dir, "tabs", "events.jsonl");
    const later = new Date(Date.now() + 5000);
    utimesSync(file, later, later);
  };

  it("refreshes when the file changes, keeping the selection and the open items", () => {
    const v = open(60);
    v.press("4");
    goTo(v, "Finding: Copy drops");
    v.press(KEYS.enter);
    expect(v.viewer.poll()).toBe(false); // nothing changed
    v.tui.requestRender.mockClear();

    appendFileSync(join(dir, "tabs", "events.jsonl"), `${JSON.stringify(ev("finding", { ...at("12:00", "2025-12-18"), title: "Late finding", author: { kind: "agent", name: "reviewer" } }))}\n`);
    bump();
    expect(v.viewer.poll()).toBe(true);
    expect(v.tui.requestRender).toHaveBeenCalled();
    expect(v.text()).toContain("Late finding");
    expect(v.selected()).toContain("▾ ⚑ Finding: Copy drops"); // selection and open state kept
    expect(v.bar(80)).toContain("Findings (5)");
  });

  it("polls on an interval that dispose clears", () => {
    vi.useFakeTimers();
    const v = open(60, { watchMs: 200 });
    expect(vi.getTimerCount()).toBe(1);
    v.tui.requestRender.mockClear();
    vi.advanceTimersByTime(600);
    expect(v.tui.requestRender).not.toHaveBeenCalled(); // no change, no redraw

    appendFileSync(join(dir, "tabs", "events.jsonl"), `${JSON.stringify(ev("note", { ...at("12:00", "2025-12-18"), title: "Appeared while open" }))}\n`);
    bump();
    vi.advanceTimersByTime(200);
    expect(v.tui.requestRender).toHaveBeenCalled();
    expect(v.text()).toContain("Note: Appeared while open");

    v.viewer.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the interval is cleared when the overlay closes", () => {
    vi.useFakeTimers();
    const v = open(60, { watchMs: 200 });
    v.press(KEYS.escape);
    expect(v.done).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not start a timer when watching is off", () => {
    vi.useFakeTimers();
    open(60, { watchMs: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the binder list refreshes too", () => {
    const v = makeViewer(dir, { view: "list" }, { rows: 30, currentRootId: "tabs" });
    expect(v.viewer.poll()).toBe(false);
    writeBinder(dir, "newcomer", [ev("meta", { ...at("09:00"), key: "branch", value: "brand-new" })], { repo_name: "newcomer" });
    expect(v.viewer.poll()).toBe(true);
    expect(v.text()).toContain("newcomer");
  });
});
