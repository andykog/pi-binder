import { initTheme } from "@earendil-works/pi-coding-agent";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyFilter, cycle, facetOptions, matchesFilter, NEEDS_ACTION, NO_FILTER } from "../src/tui/filters.ts";
import type { Node } from "../src/tui/rows.ts";
import { makeTempDir } from "./helpers.ts";
import { at, ev, goTo, KEYS, makeViewer, writeBinder, writeTabBinder } from "./tui-helpers.ts";

let dir: string;
beforeAll(() => initTheme(undefined, false));
beforeEach(() => {
  dir = makeTempDir();
  writeTabBinder(dir);
});

const open = (rows = 60) => makeViewer(dir, { view: "binder", rootId: "tabs" }, { rows, currentRootId: "tabs" });
type V = ReturnType<typeof open>;
const footer = (v: V) => v.render(100).at(-2)!.replace(/[│ ]+$/, "").replace(/^│ /, "");
const status = (v: V) => v.render(100).at(-3)!.replace(/[│ ]+$/, "").replace(/^│ /, "");
const bar = (v: V) => v.bar().trim();
/** The rows of the body that are entries (the first part of each line, without the gutter). */
const rows = (v: V) => v.text(100).split("\n").slice(3, -3).map((l) => l.replace(/^│[▌ ] ?/, "").replace(/ *│$/, "")).filter((l) => l.trim() !== "");

const node = (key: string, title: string, facet?: Node["facet"], extra: Partial<Node> = {}): Node => ({ key, kind: "entry", title, ...(facet ? { facet } : {}), ...extra });

describe("filter rules", () => {
  const nodes = [
    { key: "d1", kind: "day", title: "── Mon ──" } satisfies Node,
    node("a", "Finding: race", { type: "finding", author: "agent", state: "open" }),
    node("b", "Finding: typo", { type: "finding", author: "human", state: "resolved" }, { body: { markdown: "A Typo in the README" } }),
    { key: "d2", kind: "day", title: "── Tue ──" } satisfies Node,
    node("c", "Check: npm test", { type: "check", author: "agent", state: "pass" }),
    node("g", "Comments", [{ type: "comment", author: "human", state: "resolved" }, { type: "comment", author: "human", state: "open" }]),
    { key: "i", kind: "info", title: "info" } satisfies Node,
  ];
  const keys = (f: Parameters<typeof applyFilter>[1]) => applyFilter(nodes, f).map((n) => n.key);

  it("filters by type, author kind and state, alone or together", () => {
    expect(keys({ query: "", type: "finding" })).toEqual(["d1", "a", "b"]);
    expect(keys({ query: "", author: "human" })).toEqual(["d1", "b", "d2", "g"]);
    expect(keys({ query: "", state: "pass" })).toEqual(["d2", "c"]);
    expect(keys({ query: "", type: "finding", author: "human" })).toEqual(["d1", "b"]);
    expect(keys({ query: "", type: "check", author: "human" })).toEqual([]);
  });

  it("open and blocked is one state filter; a group matches when any of its rows does", () => {
    expect(keys({ query: "", state: NEEDS_ACTION })).toEqual(["d1", "a", "d2", "g"]);
  });

  it("searches the text of a row, its body included, every word, ignoring case", () => {
    expect(keys({ query: "TYPO" })).toEqual(["d1", "b"]);
    expect(keys({ query: "readme typo" })).toEqual(["d1", "b"]);
    expect(keys({ query: "readme race" })).toEqual([]);
    expect(matchesFilter(nodes[1]!, { query: "race", type: "finding" })).toBe(true);
  });

  it("keeps a day separator only above rows that stay, and drops information rows while a filter is on", () => {
    expect(keys({ query: "npm" })).toEqual(["d2", "c"]);
    expect(applyFilter(nodes, NO_FILTER)).toHaveLength(nodes.length);
  });

  it("offers the values that the rows have, in a stable order, and cycles through them and back to any", () => {
    expect(facetOptions(nodes)).toEqual({ type: ["finding", "check", "comment"], author: ["human", "agent"], state: ["open", "pass", "resolved"] });
    expect(cycle([undefined, "a", "b"], undefined)).toBe("a");
    expect(cycle([undefined, "a", "b"], "b")).toBeUndefined();
    expect(cycle([undefined, "a"], "zzz")).toBeUndefined(); // a value that is not in the list starts over
  });
});

describe("search with /", () => {
  it("types into a search box in the bar; the rows are narrowed as you type; Enter keeps it", () => {
    const v = open();
    v.press("/");
    expect(bar(v)).toContain("Search:");
    expect(footer(v)).toBe("↑↓ move · Enter keep · Esc clear");
    v.press(..."lock");
    expect(bar(v)).toContain("Search: lock▏");
    const text = v.text();
    expect(text).toContain("Why not a lock file?");
    expect(text).not.toContain("Pi's diff helpers");
    expect(text).toContain('Filter: search "lock" · ');
    v.press(KEYS.enter);
    expect(bar(v)).toContain("[Timeline]"); // the tabs are back; the search stays
    expect(v.text()).toContain('Filter: search "lock"');
    expect(footer(v)).toContain("Esc clear filter");
  });

  it("Esc while typing clears the search; Esc after Enter clears it too, and the next Esc closes", () => {
    const v = open();
    v.press("/", ..."lock", KEYS.escape);
    expect(v.text()).not.toContain("Filter:");
    expect(v.text()).toContain("Pi's diff helpers");
    v.press("/", ..."lock", KEYS.enter, KEYS.escape);
    expect(v.text()).not.toContain("Filter:");
    expect(v.done).not.toHaveBeenCalled();
    v.press(KEYS.escape);
    expect(v.done).toHaveBeenCalled();
  });

  it("q works like Esc, but is a letter while typing a search", () => {
    const v = open();
    v.press("/", "q");
    expect(v.text()).toContain('Filter: search "q"');
    v.press(KEYS.enter, "q");
    expect(v.text()).not.toContain("Filter:");
    v.press("f", "q"); // leaves the filter row
    v.press("l", "/", "q");
    expect(v.viewer.current).toBe("list");
    v.press(KEYS.enter, "q"); // clears the list filter
    expect(v.viewer.current).toBe("list");
    v.press("q");
    expect(v.viewer.current).toBe("binder");
    expect(v.done).not.toHaveBeenCalled();
    v.press("q");
    expect(v.done).toHaveBeenCalledTimes(1);
  });

  it("Backspace edits; letters like l and e are typed, not commands; ↑↓ still select", () => {
    const v = open();
    v.press("/", ..."leex", KEYS.backspace, KEYS.backspace);
    expect(bar(v)).toContain("Search: le▏");
    expect(v.viewer.current).toBe("binder");
    v.press(KEYS.up, KEYS.down);
    expect(v.selected()).toBeDefined();
  });

  it("searches the body and the author, and says when nothing matches", () => {
    const v = open();
    v.press("/", ..."jsdiff", KEYS.enter);
    expect(v.text()).toContain("Pi's diff helpers instead of jsdiff");
    v.press(KEYS.escape, "/", ..."alice", KEYS.enter);
    expect(v.text()).toContain("Why not a lock file?");
    v.press(KEYS.escape, "/", ..."zzzzz", KEYS.enter);
    expect(v.text()).toContain("Nothing matches.");
  });

  it("works on the Steps, Findings and Artifacts tabs, each with its own search", () => {
    const v = open();
    v.press("3", "/", ..."session", KEYS.enter);
    expect(v.text()).toContain("Session lookup");
    expect(v.text()).not.toContain("Copy plan");
    v.press("4", "/", ..."typo", KEYS.enter);
    expect(v.text()).toContain("Typo in the README");
    expect(v.text()).not.toContain("Hook runs twice");
    v.press("6", "/", ..."diff", KEYS.enter);
    expect(v.text()).toContain("diff-view.png");
    expect(v.text()).not.toContain("test-output.txt");
    v.press("3");
    expect(v.text()).toContain('search "session"'); // kept per tab
  });

  it("a paste goes into the search box as one line, on every tab and in the binder list; outside of a search it does nothing", () => {
    const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
    const v = open();
    v.press(paste("q"));
    expect(v.done).not.toHaveBeenCalled();
    v.press("/", "a", paste(" lock\r\n  \x1b[1mfile\x1b[0m\n"));
    expect(bar(v)).toContain("Search: a lock file▏");
    expect(v.text()).toContain("Why not a lock file?");
    v.press(KEYS.escape, "2", "/", paste("copy steps"));
    v.render();
    expect(bar(v)).toContain("Search: copy steps▏  1/1");
    v.press(KEYS.escape, "l", "/", paste("feat/binder"), paste("\n"));
    expect(v.text()).toContain("Filter: feat/binder▏");
  });

  it("the binder list is searched with /", () => {
    writeBinder(dir, "second", [ev("meta", { ...at("09:00"), key: "branch", value: "unique-branch" })], { repo_name: "second" });
    const v = makeViewer(dir, { view: "list" }, { rows: 30, currentRootId: "tabs" });
    v.press("/", ..."unique");
    expect(v.text()).toContain("second");
    expect(v.text()).not.toContain("feat/binder-viewer");
  });
});

describe("filters with f", () => {
  it("t cycles the type through the types the tab has, a the author kind, s the state, c clears", () => {
    const v = open();
    v.press("f");
    expect(bar(v)).toBe("Filter: type any · author any · state any");
    expect(footer(v)).toBe("t type · a author · s state · c clear · Esc done");
    v.press("a");
    expect(bar(v)).toContain("author human");
    v.press(KEYS.escape);
    const text = v.text();
    expect(text).toContain("Reply on finding: Copy drops blocked notes"); // by the user
    expect(text).toContain("Comment: Why not a lock file?"); // alice
    expect(text).not.toContain("Step 1 started"); // agent
    expect(text).toContain("Filter: author human · ");

    v.press("f", "a");
    expect(bar(v)).toContain("author agent");
    v.press("a");
    expect(bar(v)).toContain("author any"); // this binder has no bot entries: back to any
    v.press("a", "c");
    expect(bar(v)).toBe("Filter: type any · author any · state any");
    v.press(KEYS.enter);
    expect(v.text()).not.toContain("Filter:");
  });

  it("filters the Timeline by type and by state", () => {
    const v = open();
    v.press("f", "t"); // the first type in the binder
    v.press(KEYS.escape);
    const first = /Filter: type (\S+)/.exec(v.text())![1]!;
    expect(first).toBeDefined();
    v.press("f", "c", "s"); // the first state
    expect(bar(v)).toMatch(/state \S+/);
    v.press("c", "t");
    for (let i = 0; i < 10 && !bar(v).includes("type check"); i++) v.press("t");
    v.press(KEYS.escape);
    const t = v.text();
    expect(t).toContain("Check: npm test");
    expect(t).not.toContain("Finding:");
    v.press("f", "s");
    const state = /state (\S+)/.exec(bar(v))![1]!;
    expect(state).toBe("open"); // the first state the Timeline has
  });

  it("the state filter replaces `a`: the Findings tab starts with open and blocked, and the others are one `s` away", () => {
    const v = open();
    v.press("4");
    expect(bar(v)).toContain("Findings (4)");
    expect(v.text()).toContain("Filter: state open + blocked");
    expect(v.text()).not.toContain("Unused import");
    v.press("a");
    expect(v.text()).not.toContain("Unused import"); // `a` is not a command outside the filter row
    v.press("f", "s", KEYS.escape); // every state
    expect(v.text()).toContain("Unused import");
    v.press("f", "a", KEYS.escape);
    expect(v.text()).toContain("Filter: author human · ");
    expect(v.text()).toContain("Typo in the README"); // still open, by a human
    expect(v.text()).not.toContain("Hook runs twice"); // an agent
  });

  it("the Steps tab filters by state", () => {
    const v = open();
    v.press("3", "f", "s");
    const state = /state (\S+)/.exec(bar(v))![1]!;
    v.press(KEYS.escape);
    expect(v.text()).toContain(`Filter: state ${state}`);
    expect(v.text()).toMatch(/ [1-4] of 6 shown/); // the five steps and the Earlier steps row
  });

  it("↑↓ move the selection in the filter row, and Esc, Enter and f leave it", () => {
    const v = open();
    v.press("f", KEYS.up);
    expect(v.selected()).toBeDefined();
    v.press("f");
    expect(bar(v)).toContain("[Timeline]");
    v.press("f", KEYS.enter);
    expect(bar(v)).toContain("[Timeline]");
    v.press("f", "2", "x"); // other keys are ignored in the row
    expect(bar(v)).toContain("Filter:");
  });

  it("f on the Plan tab does nothing", () => {
    const v = open();
    v.press("2", "f");
    expect(bar(v)).toContain("[Plan]");
    expect(footer(v)).not.toContain("t type");
  });
});

describe("a link into a hidden row clears the filter", () => {
  it("shows `Filter cleared` and the target, and ← comes back", () => {
    const v = open();
    v.press("3", "/", ..."zzz", KEYS.enter); // the Steps tab shows nothing
    expect(v.text()).toContain("Nothing matches.");
    v.press("1");
    goTo(v, "Finding: Copy drops");
    v.press(KEYS.enter);
    goTo(v, "→ step 2 Copy plan");
    v.press(KEYS.enter);
    expect(bar(v)).toContain("[Steps (1/5)]");
    expect(status(v)).toBe("Filter cleared");
    expect(v.selected()).toContain("Copy plan");
    expect(v.text()).not.toContain("Filter:");
    v.press(KEYS.left);
    expect(bar(v)).toContain("[Timeline]");
  });

  it("a target that the filter shows does not clear it", () => {
    const v = open();
    v.press("3", "/", ..."copy", KEYS.enter);
    v.press("1");
    goTo(v, "Finding: Copy drops");
    v.press(KEYS.enter);
    goTo(v, "→ step 2 Copy plan");
    v.press(KEYS.enter);
    expect(status(v)).toBe("");
    expect(v.text()).toContain('search "copy"');
  });

  it("a finding hidden by the search clears it on the Findings tab (the state filter too)", () => {
    const v = open();
    v.press("4", "/", ..."zzz", KEYS.enter);
    v.press("3");
    goTo(v, "Copy plan");
    v.press(KEYS.enter);
    goTo(v, "Deviation: Pi's diff helpers");
    v.press(KEYS.enter);
    goTo(v, "→ cites finding: Unused import");
    v.press(KEYS.enter);
    expect(status(v)).toBe("Filter cleared");
    expect(v.selected()).toContain("Finding: Unused import");
    expect(v.text()).not.toContain("Filter:");
  });
});
