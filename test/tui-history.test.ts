import { initTheme } from "@earendil-works/pi-coding-agent";
import { resetCapabilitiesCache, setCapabilities } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTempDir } from "./helpers.ts";
import { at, ev, goTo, KEYS, makeViewer, plain, sampleEvents, writeBinder, writeTabBinder } from "./tui-helpers.ts";
import type { Palette } from "../src/tui/style.ts";

let dir: string;
let ids: ReturnType<typeof writeTabBinder>["ids"];
beforeAll(() => initTheme(undefined, false));
beforeEach(() => {
  dir = makeTempDir();
  setCapabilities({ images: null, trueColor: true, hyperlinks: false });
  ids = writeTabBinder(dir, "tabs").ids;
});
afterEach(() => {
  vi.useRealTimers();
  resetCapabilitiesCache();
});

const open = (rootId = "tabs", rows = 60, palette: Palette = plain) => makeViewer(dir, { view: "binder", rootId }, { rows, currentRootId: rootId, palette });
type V = ReturnType<typeof open>;
const footer = (v: V) => v.render(100).at(-2)!.replace(/[│ ]+$/, "").replace(/^│ /, "");
const bar = (v: V) => v.render(100)[1]!;

/** Timeline: the finding's link to step 2, followed. Leaves the Steps tab with step 2 open. */
const jumpToStep = (v: V) => {
  goTo(v, "Finding: Copy drops");
  v.press(KEYS.enter);
  goTo(v, "→ step 2 Copy plan");
  v.press(KEYS.enter);
};

/** A binder that copies the plan of `tabs`: its link goes to the other binder. */
const copyBinder = (rootId = "copy-1") => writeBinder(dir, rootId, [ev("plan", { ...at("12:00"), markdown: "# Copy", steps: [{ n: 1, title: "A" }], reset: [], copied_from: { root_session: "tabs", id: ids.plan2 } })]);
const jumpToCopied = (v: V) => {
  goTo(v, "Plan revision 1");
  v.press(KEYS.enter);
  goTo(v, "→ copied from binder tabs");
  v.press(KEYS.enter);
};

describe("← back and → forward", () => {
  it("← goes back across tabs and → forward again", () => {
    const v = open();
    jumpToStep(v);
    expect(bar(v)).toContain("[Steps (1/5)]");
    expect(v.selected()).toContain("▾ 2 Copy plan");

    v.press(KEYS.left);
    expect(bar(v)).toContain("[Timeline]");
    expect(v.selected()).toContain("→ step 2 Copy plan");

    v.press(KEYS.right);
    expect(bar(v)).toContain("[Steps (1/5)]");
    expect(v.selected()).toContain("▾ 2 Copy plan");
    expect(v.done).not.toHaveBeenCalled();
  });

  it("← and → do nothing when there is nowhere to go", () => {
    const v = open();
    const before = v.text();
    v.press(KEYS.left, KEYS.right);
    expect(v.text()).toBe(before);
    expect(v.done).not.toHaveBeenCalled();
    jumpToStep(v);
    const steps = v.text();
    v.press(KEYS.right); // nothing ahead
    expect(v.text()).toBe(steps);
  });

  it("goes back and forward across binders", () => {
    copyBinder();
    const v = open("copy-1");
    jumpToCopied(v);
    expect(v.render(100)[0]).toContain("feat/binder-viewer");
    expect(v.selected()).toContain("Plan revision 2");

    v.press(KEYS.left);
    expect(v.render(100)[0]).not.toContain("feat/binder-viewer");
    expect(v.selected()).toContain("→ copied from binder tabs");

    v.press(KEYS.right);
    expect(v.render(100)[0]).toContain("feat/binder-viewer");
    expect(v.selected()).toContain("Plan revision 2");
    expect(v.done).not.toHaveBeenCalled();
  });

  it("a new jump clears the places ahead", () => {
    const v = open();
    jumpToStep(v);
    v.press(KEYS.left);
    expect(footer(v)).toMatch(/^→ forward · /);
    v.press(KEYS.enter); // the same link again
    expect(bar(v)).toContain("[Steps (1/5)]");
    expect(footer(v)).toMatch(/^← back · /);
    expect(footer(v)).not.toContain("→ forward");
    v.press(KEYS.right);
    expect(bar(v)).toContain("[Steps (1/5)]"); // nothing ahead: stays
  });

  it("a tab switch by hand keeps the history", () => {
    const v = open();
    jumpToStep(v);
    v.press("4", "5");
    expect(bar(v)).toContain("[Artifacts");
    expect(footer(v)).toMatch(/^← back · /);
    v.press(KEYS.left);
    expect(bar(v)).toContain("[Timeline]");
    expect(v.selected()).toContain("→ step 2 Copy plan");
    // the place that ← left (the Artifacts tab) is ahead
    v.press(KEYS.right);
    expect(bar(v)).toContain("[Artifacts");
  });

  it("opening the list clears it, and so does opening another binder from the list", () => {
    writeBinder(dir, "other", [ev("note", { ...at("09:00"), title: "Other note" })], { repo_name: "other", started_at: "2025-12-10T09:00:00.000Z" });
    const v = open();
    jumpToStep(v);
    v.press(KEYS.left);
    expect(footer(v)).toMatch(/^→ forward · /);
    v.press("l");
    expect(v.viewer.current).toBe("list");
    v.press(KEYS.escape);
    expect(v.viewer.current).toBe("binder");
    expect(footer(v)).not.toMatch(/← back|→ forward/);
    v.press(KEYS.left, KEYS.right);
    expect(v.viewer.current).toBe("binder");
  });

  it("opening another binder from the list clears it", () => {
    vi.useFakeTimers();
    writeBinder(dir, "other", [ev("note", { ...at("09:00"), title: "Other note" })], { repo_name: "other", started_at: "2025-12-10T09:00:00.000Z" });
    const v = open();
    jumpToStep(v);
    expect(footer(v)).toMatch(/^← back · /);
    v.press("l", KEYS.down, KEYS.enter);
    expect(v.text()).toContain("Note: Other note");
    expect(footer(v)).not.toMatch(/← back|→ forward/);
    expect(v.viewer.blinking).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("back to Plan edits restores its revision", () => {
    const v = open();
    goTo(v, "Plan revision 1");
    v.press(KEYS.enter);
    goTo(v, "→ plan edits, revision 1");
    v.press(KEYS.enter);
    expect(v.text()).toContain("Plan edits · revision 1 of 2");
    v.press("=");
    expect(v.text()).toContain("Plan edits · revision 2 of 2");

    v.press(KEYS.left);
    expect(bar(v)).toContain("[Timeline]");
    expect(v.selected()).toContain("→ plan edits, revision 1");

    v.press(KEYS.right);
    expect(bar(v)).toContain("[Plan]");
    expect(v.text()).toContain("Plan edits · revision 2 of 2");

  });

  it("the plan itself (not its edits) is a place too", () => {
    const v = open();
    jumpToStep(v);
    v.press("2");
    expect(v.text()).toContain("revision 2 of 2");
    v.press(KEYS.left);
    expect(bar(v)).toContain("[Timeline]");
    v.press(KEYS.right);
    expect(bar(v)).toContain("[Plan]");
    expect(v.text()).toContain("pi-binder extension · revision 2 of 2");
    expect(v.text()).not.toContain("Plan edits");
  });

  it("the footer shows ← back first, and → forward only after going back", () => {
    const v = open();
    expect(footer(v)).not.toMatch(/← back|→ forward/);
    jumpToStep(v);
    expect(footer(v)).toBe("← back · ↑↓ select · Space collapse · e editor · l binders");
    v.press(KEYS.left);
    expect(footer(v)).toBe("→ forward · ↑↓ select · Enter go to step · p parent");
    v.press(KEYS.right);
    expect(footer(v)).toBe("← back · ↑↓ select · Space collapse · e editor · l binders");

    // Two jumps, one step back: both are there, back first.
    v.press("5", KEYS.enter);
    goTo(v, "→ Check: npm test");
    v.press(KEYS.enter);
    expect(bar(v)).toContain("[Timeline]");
    v.press(KEYS.left);
    expect(bar(v)).toContain("[Artifacts");
    expect(footer(v)).toMatch(/^← back · → forward · ↑↓ select · /);
  });

  it("remembers 50 places", () => {
    const v = open();
    jumpToStep(v);
    for (let i = 0; i < 59; i++) v.press("1", KEYS.enter); // the link is still selected in the Timeline
    let steps = 0;
    while (footer(v).startsWith("← back") && steps < 100) {
      v.press(KEYS.left);
      steps++;
    }
    expect(steps).toBe(50);
  });

  it("Esc closes the overlay; it does not go back", () => {
    const v = open();
    jumpToStep(v);
    v.press(KEYS.escape);
    expect(v.done).toHaveBeenCalledTimes(1);
    expect(bar(v)).toContain("[Steps (1/5)]");
  });

  it("Esc in Plan edits leaves them (the history stays); the next Esc closes the overlay", () => {
    const v = open();
    goTo(v, "Plan revision 1");
    v.press(KEYS.enter);
    goTo(v, "→ plan edits, revision 1");
    v.press(KEYS.enter);
    expect(footer(v)).toBe("← back · = newer · r reset plan to this · e editor · Esc close");
    v.press(KEYS.escape);
    expect(bar(v)).toContain("[Plan]");
    expect(v.text()).not.toContain("Plan edits");
    expect(footer(v)).toMatch(/^← back · /);
    expect(v.done).not.toHaveBeenCalled();
    v.press(KEYS.escape);
    expect(v.done).toHaveBeenCalledTimes(1);
  });

  it("Esc clears a filter before it closes the overlay, and does not go back", () => {
    const v = open();
    jumpToStep(v);
    v.press("/", ..."copy", KEYS.enter);
    v.press(KEYS.escape);
    expect(v.text()).not.toContain("Filter:");
    expect(footer(v)).toMatch(/^← back · /);
    expect(bar(v)).toContain("[Steps");
    expect(v.done).not.toHaveBeenCalled();
    v.press(KEYS.escape);
    expect(v.done).toHaveBeenCalledTimes(1);
  });
});

describe("the blink of ← back", () => {
  const marked: Palette = { fg: plain.fg, bg: (color, text) => `⟦${color}|${text}⟧`, bold: (text) => `*${text}*` };
  const lit = "⟦customMessageBg|*← back*⟧";

  it("blinks 3 times when back becomes available: on right after the jump, then off, on, … and off after about a second", () => {
    vi.useFakeTimers();
    const v = open();
    expect(v.viewer.blinking).toBe(false);
    jumpToStep(v);
    const phases = [v.viewer.blinking];
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(160);
      phases.push(v.viewer.blinking);
    }
    expect(phases).toEqual([true, false, true, false, true, false, false]);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(v.viewer.blinking).toBe(false);
  });

  it("asks Pi to draw again at every phase", () => {
    vi.useFakeTimers();
    const v = open();
    jumpToStep(v);
    v.tui.requestRender.mockClear();
    vi.advanceTimersByTime(160 * 6);
    expect(v.tui.requestRender).toHaveBeenCalledTimes(6);
  });

  it("highlights the hint with the message background, in bold, while it is on", () => {
    vi.useFakeTimers();
    const v = open("tabs", 60, marked);
    jumpToStep(v);
    expect(v.viewer.blinking).toBe(true);
    expect(v.render(100).join("\n")).toContain(lit);
    vi.advanceTimersByTime(160);
    expect(v.render(100).join("\n")).not.toContain("customMessageBg|*←");
    expect(footer(v)).toMatch(/^← back · /);
    vi.advanceTimersByTime(160);
    expect(v.render(100).join("\n")).toContain(lit);
    vi.advanceTimersByTime(160 * 4);
    expect(v.render(100).join("\n")).not.toContain("customMessageBg");
  });

  it("does not restart on a second jump while back is already available", () => {
    vi.useFakeTimers();
    const v = open();
    jumpToStep(v);
    vi.advanceTimersByTime(160);
    expect(v.viewer.blinking).toBe(false);
    v.press("5", KEYS.enter);
    goTo(v, "→ Check: npm test");
    v.press(KEYS.enter); // the second jump: back had places already
    expect(v.viewer.blinking).toBe(false); // a restart would have lit it again
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(160 * 5);
    expect(v.viewer.blinking).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("blinks again when back appears by →, and not on a jump that adds to the places", () => {
    vi.useFakeTimers();
    const v = open();
    jumpToStep(v);
    vi.advanceTimersByTime(1000);
    v.press(KEYS.left); // back is empty
    vi.advanceTimersByTime(1000);
    expect(v.viewer.blinking).toBe(false);
    v.press(KEYS.right); // back is there again
    expect(v.viewer.blinking).toBe(true);
    vi.advanceTimersByTime(160);
    expect(v.viewer.blinking).toBe(false);
    vi.advanceTimersByTime(160);
    expect(v.viewer.blinking).toBe(true);
  });

  it("does not blink when ← leaves places behind it", () => {
    vi.useFakeTimers();
    const v = open();
    jumpToStep(v);
    v.press("5", KEYS.enter);
    goTo(v, "→ Check: npm test");
    v.press(KEYS.enter);
    vi.advanceTimersByTime(1000);
    v.press(KEYS.left); // back still has a place
    expect(v.viewer.blinking).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not blink for a jump that did not happen", () => {
    vi.useFakeTimers();
    writeBinder(dir, "child", [ev("meta", { ...at("12:01"), key: "related", value: "nowhere" })]);
    const v = open("child", 40);
    goTo(v, "Related binder nowhere");
    v.press(KEYS.enter, KEYS.down, KEYS.enter);
    expect(v.viewer.blinking).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("dispose clears the timer", () => {
    vi.useFakeTimers();
    const v = open();
    jumpToStep(v);
    expect(vi.getTimerCount()).toBe(1);
    v.viewer.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(v.viewer.blinking).toBe(false);
  });

  it("forgetting the history (the list) clears the timer too", () => {
    vi.useFakeTimers();
    const v = open();
    jumpToStep(v);
    expect(vi.getTimerCount()).toBe(1);
    v.press("l");
    expect(vi.getTimerCount()).toBe(0);
    expect(v.viewer.blinking).toBe(false);
  });
});

describe("Space", () => {
  it("opens and collapses the selected row; Enter does the same", () => {
    const v = open();
    goTo(v, "Check: npm test");
    expect(v.selected()).toContain("▸");
    expect(footer(v)).toContain("Space open");
    v.press(KEYS.space);
    expect(v.selected()).toContain("▾");
    expect(v.text()).toContain("2 tests failed");
    expect(footer(v)).toContain("Space collapse");
    v.press(KEYS.space);
    expect(v.selected()).toContain("▸");
    expect(v.text()).not.toContain("2 tests failed");
    v.press(KEYS.enter);
    expect(v.selected()).toContain("▾");
    v.press(KEYS.enter);
    expect(v.selected()).toContain("▸");
  });

  it("does nothing on a row that has nothing to open", () => {
    const v = open();
    goTo(v, "Step 1 started");
    const before = v.text();
    v.press(KEYS.space);
    expect(v.text()).toBe(before);
    expect(v.done).not.toHaveBeenCalled();
  });

  it("on a link inside an open item, collapses the item and selects it", () => {
    const v = open();
    goTo(v, "Finding: Copy drops");
    v.press(KEYS.enter);
    goTo(v, "→ step 2 Copy plan");
    expect(footer(v)).toBe("↑↓ select · Enter go to step · p parent");
    v.press(KEYS.space);
    expect(bar(v)).toContain("[Timeline]"); // it did not follow the link
    expect(v.selected()).toContain("▸ ⚑ Finding: Copy drops");
    expect(v.text()).not.toContain("→ step 2 Copy plan");
    expect(footer(v)).not.toMatch(/^← back/);
  });

  it("on an artifact's link, collapses the artifact and selects it", () => {
    const v = open();
    v.press("5", KEYS.enter);
    goTo(v, "→ Check: npm test");
    v.press(KEYS.space);
    expect(bar(v)).toContain("[Artifacts");
    expect(v.selected()).toContain("test-output.txt");
    expect(v.text()).not.toContain("→ Check: npm test");
  });

  it("on a `▸ N more lines` row, shows them all", () => {
    const v = open();
    v.press("5");
    goTo(v, "test-output.txt");
    v.press(KEYS.space);
    expect(v.text()).not.toContain("test line 20");
    goTo(v, "▸ 10 more lines");
    v.press(KEYS.space);
    expect(v.text()).toContain("test line 20");
    expect(v.text()).not.toContain("more lines");
  });

  it("does not page down; ctrl+f and PageDown do", () => {
    writeBinder(dir, "root-1", sampleEvents());
    const v = makeViewer(dir, { view: "binder", rootId: "root-1" }, { rows: 20 });
    v.render();
    const firstBodyLine = () => v.render(80)[3]!;
    v.press("g");
    const top = firstBodyLine();
    v.press(KEYS.space);
    expect(firstBodyLine()).toBe(top);
    v.press(KEYS.ctrlF);
    const paged = firstBodyLine();
    expect(paged).not.toBe(top);
    v.press("g", KEYS.pageDown);
    expect(firstBodyLine()).toBe(paged);
  });

  it("is typed into a search, not an action", () => {
    const v = open();
    v.press("3", "/", ..."copy", KEYS.space, ..."plan");
    expect(v.text()).toContain("Search: copy plan");
  });
});
