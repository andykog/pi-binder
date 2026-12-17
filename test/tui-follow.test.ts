import { appendFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { BinderEvent } from "../src/store.ts";
import { makeTempDir } from "./helpers.ts";
import { at, ev, KEYS, makeViewer, writeBinder } from "./tui-helpers.ts";

let dir: string;

/** 30 notes, then a finding with a 6-line body: the newest entry sits at the bottom of a small view. */
function events(bodyLines = 6): BinderEvent[] {
  const notes = Array.from({ length: 30 }, (_, i) => ev("note", { ...at(`09:${String(i).padStart(2, "0")}`), title: `Note ${i + 1}` }));
  const body = Array.from({ length: bodyLines }, (_, i) => `Body line ${i + 1}`).join("\n\n");
  return [...notes, ev("finding", { ...at("10:00"), title: "Last finding", body, author: { kind: "agent", name: "reviewer" } })];
}

const open = (rows = 20) => makeViewer(dir, { view: "binder", rootId: "follow" }, { rows, currentRootId: "follow" });
type V = ReturnType<typeof open>;

function append(title: string): void {
  const file = join(dir, "follow", "events.jsonl");
  appendFileSync(file, `${JSON.stringify(ev("note", { ...at("11:00"), title }))}\n`);
  const later = new Date(Date.now() + 5000);
  utimesSync(file, later, later);
}

/** The body lines: between the tab bar rule and the blank line above the footer. */
const body = (v: V) => v.text().split("\n").slice(3, -3);

beforeEach(() => {
  dir = makeTempDir();
});

describe("opening an item at the bottom", () => {
  it("scrolls so the open content is visible", () => {
    writeBinder(dir, "follow", events(3));
    const v = open();
    expect(v.selected()).toContain("Last finding");
    expect(v.text()).not.toContain("Body line 3");
    v.press(KEYS.enter);
    const shown = body(v).join("\n");
    expect(shown).toContain("Last finding");
    expect(shown).toContain("Body line 3");
    expect(shown).toContain("10:00 · reviewer"); // the meta line, the last line of the block
  });

  it("keeps the row on show when the content is taller than the view", () => {
    writeBinder(dir, "follow", events(10));
    const v = open();
    v.press(KEYS.enter);
    const shown = body(v);
    expect(shown[0]).toContain("Last finding");
    expect(v.selected()).toContain("Last finding");
  });

  it("scrolls to the rest of the body after `▸ N more lines`", () => {
    writeBinder(dir, "follow", events(10));
    const v = open(40);
    v.press(KEYS.enter, KEYS.down); // open, then the `▸ N more lines` row
    expect(v.selected()).toContain("more lines");
    v.press(KEYS.enter);
    const shown = body(v).join("\n");
    expect(shown).toContain("Body line 10");
    expect(v.selected()).toContain("Last finding"); // the selection goes back to the item
  });
});

describe("new entries", () => {
  it("are followed when the view is at the end", () => {
    writeBinder(dir, "follow", events());
    const v = open();
    v.render();
    append("Arrived while watching");
    expect(v.viewer.poll()).toBe(true);
    expect(body(v).join("\n")).toContain("Note: Arrived while watching");
    expect(v.selected()).toBeDefined(); // the selection stays on show
  });

  it("leave the view where it is when it is scrolled up", () => {
    writeBinder(dir, "follow", events());
    const v = open();
    v.press("g");
    v.render();
    append("Arrived below");
    v.viewer.poll();
    const shown = body(v);
    expect(shown.join("\n")).not.toContain("Arrived below");
    expect(shown[1]).toContain("Note 1"); // under the day row
    expect(v.selected()).toContain("Note 1");

    v.press("G");
    expect(body(v).join("\n")).toContain("Note: Arrived below");
  });
});
