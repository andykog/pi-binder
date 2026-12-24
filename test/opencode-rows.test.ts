import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { locate, Rows, search } from "../gui/rows.ts";
import type { Item } from "../gui/rows.ts";
import { buildList, buildTabs, previewLines } from "../src/opencode/rows.ts";
import type { BinderEvent } from "../src/store.ts";
import { listBinders, loadBinderContent } from "../src/view/model.ts";
import { makeClock } from "../src/view/style.ts";
import { makeTempDir } from "./helpers.ts";
import { at, ev, writeBinder } from "./tui-helpers.ts";

const clock = makeClock("UTC");
let dir: string;
beforeEach(() => {
  dir = makeTempDir();
});

const tabsOf = (events: BinderEvent[], id = "root-1") => {
  writeBinder(dir, id, events);
  return buildTabs(loadBinderContent(dir, id)!, clock);
};
const text = (item: Item): string => [item.title, item.right ?? []].map((spans) => spans.map((s) => s.text).join("")).join(" | ");
const texts = (items: readonly Item[] = []): string[] => items.map(text);

const plan = (steps: { n: number; title: string; description?: string }[], markdown = "# Goal\n\nWhy.", more = {}) => ev("plan", { ...at("09:00"), markdown, steps, reset: [], ...more });

describe("the tabs of a binder", () => {
  it("say so when there is nothing", () => {
    const tabs = tabsOf([ev("meta", { ...at("09:00"), key: "session", value: "x" })]);
    expect(Object.values(tabs).map((items) => text(items[0]!))).toEqual(["Nothing recorded yet. | ", "No plan. | ", "No steps. | ", "No findings. | ", "No records. | ", "No artifacts. | "]);
  });

  it("show the plan with its text and steps open, and why a step is blocked", () => {
    const { plan: items } = tabsOf([
      plan([{ n: 1, title: "Step 1: Store", description: "Write it." }, { n: 2, title: "Viewer" }]),
      ev("update", { ...at("09:10"), step: 2, action: "block", note: "Waits for\nreview" }),
    ]);
    expect(texts(items)).toEqual(["revision 1 of 1 · Tue 16 Dec 09:00 · main | ", "▤ Goal | ", "○ Step 1: Store | pending", "⊘ 2 Viewer | blocked"]);
    expect(items[1]).toMatchObject({ body: "Why.", open: true });
    expect(items[2]).toMatchObject({ body: "Write it.", open: true });
    expect(items[3]!.meta).toBe("Waits for review");
  });

  it("show a step with its latest check, its deviations and its history", () => {
    const { steps } = tabsOf([
      plan([{ n: 1, title: "Store" }]),
      ev("update", { ...at("09:10"), step: 1, action: "resolve", commit: "abcdef123456" }),
      ev("verification", { ...at("09:11"), step: 1, title: "npm test", result: "pass" }),
      ev("deviation", { ...at("09:12"), step: 1, title: "Used a file" }),
    ]);
    expect(texts(steps)).toEqual(["✓ 1 Store | ⇄ 1  ✓ npm test  done"]);
    expect(steps[0]!.meta).toContain("commit abcdef1");
    expect(texts(steps[0]!.children)).toEqual(["✓ Step 1 done · abcdef1 | ", "✓ Check: npm test | pass", "⇄ Deviation: Used a file | "]);
  });

  it("keep a reset step under Earlier steps", () => {
    const { steps } = tabsOf([plan([{ n: 1, title: "Old" }]), plan([{ n: 1, title: "New" }], "# Goal", { reset: [1], ...at("10:00") })]);
    expect(texts(steps)).toEqual(["○ 1 New | pending", "Earlier steps (1) | ", "○ 1 Old | reset in rev 2"]);
  });

  it("show open findings before closed ones, with links and thread", () => {
    const bug = ev("finding", { ...at("09:00"), title: "Bug", body: "**Bad**", severity: "P1", file: "src/a.ts", line: 3 });
    const fixed = ev("finding", { ...at("09:01"), title: "Fixed" });
    const { findings } = tabsOf([fixed, bug, ev("update", { ...at("09:02"), about: bug.id, action: "reply", note: "On it" }), ev("update", { ...at("09:03"), about: fixed.id, action: "resolve" })]);
    expect(texts(findings)).toEqual(["Open (1) | ", "⚑ Finding: Bug | P1 open", "Closed (1) | ", "⚑ Finding: Fixed | resolved"]);
    expect(texts(findings[1]!.children)).toEqual(["→ src/a.ts:3 | ", "↩ Reply: On it | "]);
    expect(findings[1]!.children![0]!.target).toMatchObject({ type: "file", line: 3 });
    expect(texts(findings[3]!.children)).toEqual(["✓ Resolved | "]);
  });

  it("show active records by type, then the ones that no longer hold", () => {
    const old = ev("decision", { ...at("09:00"), title: "Use A" });
    const now = ev("decision", { ...at("09:01"), title: "Use B", replaces: old.id, cites: [old.id] });
    const { records } = tabsOf([old, now, ev("requirement", { ...at("09:02"), title: "Fast", author: { kind: "human", name: "User" } })]);
    expect(texts(records)).toEqual(["Requirements | ", "◆ Requirement: Fast | User", "Decisions | ", "◈ Decision: Use B | ", "Replaced or cancelled | ", "◈ Decision: Use A | replaced"]);
    expect(texts(records[3]!.children)).toEqual(["→ replaces decision: Use A | ", "→ cites decision: Use A | "]);
  });

  it("link the artifact of an edited finding to the finding, on its own tab", () => {
    const first = ev("finding", { ...at("09:00"), title: "Bug", source: "github", external_id: "1", author: { kind: "human", name: "alice" } });
    const edited = { ...first, id: "fnd_edited", body: "More", artifacts: [{ path: "artifacts/a.txt", sha256: "0", size: 1 }] };
    const tabs = tabsOf([first, edited]);
    expect(locate(tabs, tabs.artifacts[0]!.children![0]!.target!)).toEqual({ tab: "findings", key: first.id });
  });

  it("show every event on the Timeline under its day, but not the session events", () => {
    const { timeline } = tabsOf([ev("meta", { ...at("08:59"), key: "session", value: "x" }), ev("meta", { ...at("09:00"), key: "branch", value: "main" }), plan([{ n: 1, title: "A" }])]);
    expect(texts(timeline)).toEqual(["── Tue 16 Dec ── | ", "≡ Branch: main | ", "▤ Plan revision 1 · 1 step | "]);
  });
});

describe("previewLines", () => {
  it("are the first lines of a text without control characters, or why there are none", () => {
    const file = join(dir, "log.txt");
    writeFileSync(file, `\x1b[31mred\x1b[0m\tend\x07\n${"line\n".repeat(50)}`);
    expect(previewLines(file)).toHaveLength(12);
    expect(previewLines(file)[0]).toBe("red  end");
    writeFileSync(file, Buffer.from([1, 0, 2]));
    expect(previewLines(file)[0]).toContain("binary");
    expect(previewLines(join(dir, "none"))).toEqual(["(file missing)"]);
  });
});

describe("the binder list", () => {
  it("marks the current binder and shows the status", () => {
    writeBinder(dir, "root-1", [plan([{ n: 1, title: "A" }])]);
    mkdirSync(join(dir, ".trash"), { recursive: true });
    const [row] = buildList(listBinders(dir, "root-1"), clock, "root-1");
    expect(text(row!)).toMatch(/^● .*Goal \|  ▤ ○ 0\/1$/);
    expect(row!.target).toEqual({ type: "binder", rootId: "root-1" });
  });
});

describe("rows", () => {
  const item = (key: string, more: Partial<Item> = {}): Item => ({ key, kind: "entry", title: [{ text: key }], ...more });
  const head = (key: string): Item => ({ key, kind: "heading", title: [{ text: key }] });

  it("search finds all words, also inside, and keeps the headings above", () => {
    const items = [head("A"), item("apple", { body: "red fruit" }), head("B"), item("bean", { children: [item("green")] })];
    expect(search(items, "fruit RED").map((i) => i.key)).toEqual(["A", "apple"]);
    expect(search(items, "green").map((i) => i.key)).toEqual(["B", "bean"]);
    expect(texts(search(items, "zzz"))).toEqual(["No matches. | "]);
    expect(search(items, " ")).toEqual(items);
  });

  it("show the inside of open items, and stay the same object while nothing changed", () => {
    const items = [item("a", { children: [item("a1", { body: "x" })] }), item("b", { body: "x", open: true })];
    const rows = new Rows();
    const first = rows.layout(items, new Set());
    expect(first.map((r) => [r.key, r.open, r.depth])).toEqual([["a", false, 0], ["b", true, 0]]);
    const second = rows.layout(items, new Set(["a", "b"]));
    expect(second.map((r) => [r.key, r.open, r.depth])).toEqual([["a", true, 0], ["a1", false, 1], ["b", false, 0]]);
    expect(rows.layout(items, new Set(["a"]))[1]).toBe(second[1]);
  });
});
