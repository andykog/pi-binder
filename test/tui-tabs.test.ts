import { initTheme } from "@earendil-works/pi-coding-agent";
import { resetCapabilitiesCache, setCapabilities, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { stepLabel } from "../src/tui/plan-tab.ts";
import { makeTempDir } from "./helpers.ts";
import { at, ev, goTo, KEYS, makeViewer, PNG, pngOfSize, tabFixture, writeArtifact, writeBinder, writeTabBinder } from "./tui-helpers.ts";

let dir: string;
beforeAll(() => initTheme(undefined, false));
beforeEach(() => {
  dir = makeTempDir();
  setCapabilities({ images: null, trueColor: true, hyperlinks: false });
});
afterEach(() => resetCapabilitiesCache());

const open = (rootId = "tabs", rows = 60) => makeViewer(dir, { view: "binder", rootId }, { rows, currentRootId: rootId });
type V = ReturnType<typeof open>;
const footer = (v: V) => v.render(100).at(-2)!.replace(/[│ ]+$/, "").replace(/^│ /, "");
const status = (v: V) => v.render(100).at(-3)!.replace(/[│ ]+$/, "").replace(/^│ /, "");
const bar = (v: V) => v.render(100)[1]!;
/** On the Findings tab: the state filter from open and blocked to every state (`f`, `s`, then `Esc` leaves the filter row). */
const showAll = (v: V) => v.press("f", "s", KEYS.escape);

describe("Plan tab", () => {
  beforeEach(() => void writeTabBinder(dir));

  for (const width of [80, 120]) {
    it(`shows the latest revision as Markdown under a header, at ${width} columns`, () => {
      const v = open();
      v.press("2");
      expect(v.text(width)).toMatchSnapshot();
    });

    it(`shows Plan edits for the latest and the first revision, at ${width} columns`, () => {
      const v = open();
      v.press("2", "d");
      expect(v.text(width)).toMatchSnapshot();
      v.press("-");
      expect(v.text(width)).toMatchSnapshot();
    });
  }

  it("has a header with the title, revision, time and author, and the rendered text", () => {
    const v = open();
    v.press("2");
    expect(v.text()).toContain("revision 2 of 2 · Tue 16 Dec 10:25 · main");
    expect(v.text()).toContain("Session lookup");
    expect(footer(v)).toBe("↑↓ move · Space collapse · d plan edits · e editor · l binders");
  });

  it("d opens Plan edits, [ / ] change the revision and stop at the ends, Esc goes back", () => {
    const v = open();
    v.press("2", "d");
    expect(v.text()).toContain("Plan edits · revision 2 of 2");
    expect(v.text()).toContain("↻ 3 Session lookup · reset");
    expect(v.text()).toMatch(/\+ *9 - Session lookup/);
    expect(v.text()).toMatch(/- *\d+ ## Context injection/); // the diff has the steps too
    expect(v.text()).toMatch(/\+ *\d+ ## Session lookup/);
    // The latest revision has no newer one.
    expect(footer(v)).toBe("- older · e editor · Esc close");
    v.press("=");
    expect(v.text()).toContain("revision 2 of 2");
    // ← and → are history now, not revisions.
    v.press(KEYS.left, KEYS.right);
    expect(v.text()).toContain("revision 2 of 2");
    v.press("-");
    expect(v.text()).toContain("Plan edits · revision 1 of 2");
    // The first revision has no older one.
    expect(footer(v)).toBe("= newer · r reset plan to this · e editor · Esc close");
    expect(v.text()).toContain("+ 5 Docs · added");
    v.press("-");
    expect(v.text()).toContain("revision 1 of 2");
    v.press(KEYS.escape);
    expect(v.text()).toContain("revision 2 of 2");
    expect(v.text()).not.toContain("Plan edits");
    expect(v.done).not.toHaveBeenCalled();
    v.press(KEYS.escape);
    expect(v.done).toHaveBeenCalledTimes(1);
  });

  it("shows step changes of every kind, copied from, and everything for the first revision", () => {
    const events = [
      ev("plan", { ...at("09:00"), markdown: "# One", steps: [{ n: 1, title: "A" }, { n: 2, title: "B" }, { n: 3, title: "C", description: "x" }], reset: [] }),
      ev("plan", {
        ...at("09:30"),
        markdown: "# One\n\nmore",
        steps: [{ n: 1, title: "A renamed" }, { n: 3, title: "C", description: "y" }, { n: 4, title: "D" }],
        reset: [1],
        copied_from: { root_session: "other-binder-id", id: "pln_X" },
      }),
    ];
    writeBinder(dir, "changes", events);
    const v = open("changes");
    v.press("2", "d");
    const text = v.text();
    expect(text).toContain("copied from binder other-bi");
    expect(text).toContain("↻ 1 A renamed · reset");
    expect(text).toContain("− 2 B · removed");
    expect(text).toContain("~ 3 C · description changed");
    expect(text).toContain("+ 4 D · added");
    expect(text).toMatch(/\+ *3 more/);
  });

  it("marks a revision made after a step had left pending, and no other", () => {
    const v = open();
    v.press("2", "d");
    expect(v.text()).toContain("⇄ during implementation");
    v.press("-");
    expect(v.text()).toContain("Plan edits · revision 1 of 2");
    expect(v.text()).not.toContain("during implementation");
  });

  it("scrolls a long plan text with the page keys, and g goes back to the top", () => {
    const body = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
    writeBinder(dir, "long", [ev("plan", { ...at("09:00"), markdown: `# Long plan\n\n${body}`, steps: [], reset: [] })]);
    const v = open("long", 20);
    v.press("2");
    expect(v.text()).not.toContain("Paragraph 30.");
    for (let i = 0; i < 6; i++) v.press(KEYS.ctrlD);
    expect(v.text()).not.toContain("revision 1 of 1 ·");
    v.press("g");
    expect(v.text()).toContain("revision 1 of 1 ·");
  });

  it("The plan text and every step open and collapse with Space; they start open; ↑/↓ select them", () => {
    const v = open();
    v.press("2");
    expect(v.selected()).toContain("pi-binder extension");
    expect(v.text()).toContain("Store, copy, view.");
    expect(v.text()).toContain("Create the store and the tools.");
    v.press(KEYS.space);
    expect(v.text()).not.toContain("Store, copy, view.");
    expect(footer(v)).toBe("↑↓ move · Space open · d plan edits · e editor · l binders");
    v.press(KEYS.down);
    expect(v.selected()).toContain("1 Store and tools");
    v.press(KEYS.space);
    expect(v.text()).not.toContain("Create the store and the tools.");
    // a refresh keeps what was collapsed
    writeTabBinder(dir);
    v.press(KEYS.up);
    expect(v.text()).not.toContain("Store, copy, view.");
    expect(v.text()).not.toContain("Create the store and the tools.");
    expect(v.text()).toContain("Copy steps and their statuses");
    v.press(KEYS.enter);
    expect(v.text()).toContain("Store, copy, view.");
  });

  it("←/→ in the plan text do nothing and keep the scroll position", () => {
    const markdown = ["# Long plan", ...Array.from({ length: 60 }, (_, i) => `\nParagraph ${i + 1}.`)].join("\n");
    writeBinder(dir, "long-plan", [ev("plan", { ...at("09:00"), markdown, steps: [], reset: [] })]);
    const v = open("long-plan", 20);
    v.press("2");
    v.render(80); // the first render measures the text
    v.press(KEYS.ctrlD);
    const scrolled = v.text();
    expect(scrolled).not.toContain("revision 1 of 1 ·");
    v.press("=", "-");
    expect(v.text()).toBe(scrolled);
    expect(footer(v)).not.toContain("revision");
  });

  it("shows the changed text diff after a refresh (the diff is kept per revision and width, and dropped with the model)", () => {
    const plan = (text: string, extra: Record<string, unknown> = {}) => ev("plan", { ...at("09:00"), markdown: `# P\n\n${text}`, steps: [], reset: [], ...extra });
    const first = plan("First text");
    writeBinder(dir, "diffing", [first, plan("Second text")]);
    const v = open("diffing", 30);
    v.press("2", "d");
    expect(v.text(100)).toContain("+3 Second text");
    expect(v.text(60)).toContain("+3 Second text");
    writeBinder(dir, "diffing", [first, plan("Third text")]);
    v.press(KEYS.down);
    expect(v.text(100)).toContain("+3 Third text");
    expect(v.text(100)).not.toContain("Second text");
  });

  it("without a plan, the Plan and Steps tabs say so, and d does nothing", () => {
    writeBinder(dir, "no-plan", [ev("note", { title: "Just a note" })]);
    for (const width of [80, 120]) {
      const v = open("no-plan", 20);
      v.press("2");
      expect(v.text(width)).toMatchSnapshot();
      v.press("d");
      expect(v.text()).toContain("No plan.");
      v.press("3");
      expect(v.text(width)).toMatchSnapshot();
    }
  });

  it("lists the steps under the text with status, note and the full description rendered as Markdown", () => {
    const description = ["### Where", "", "Some **bold** text.", "", "```ts", "const x = 1;", "```", "", ...Array.from({ length: 20 }, (_, i) => `- item ${i + 1}`)].join("\n");
    writeBinder(dir, "rich", [
      ev("plan", { ...at("09:00"), markdown: "# Rich", steps: [{ n: 1, title: "First", description }, { n: 2, title: "Step 2: Second" }], reset: [] }),
      ev("update", { ...at("09:01"), step: 2, action: "block", note: "Waits for review" }),
    ]);
    const v = open("rich", 60);
    v.press("2");
    const text = v.text();
    expect(text).not.toContain("Steps · ");
    expect(text).toMatch(/ 1 First {2}pending/); // a title without its number gets it in front
    expect(text).toMatch(/ Step 2: Second {2}blocked/); // a title that names its number is shown as written
    expect(text).not.toContain("2 Step 2");
    expect(text).not.toContain("## 1.");
    expect(text).toContain("Waits for review");
    expect(text).toContain("const x = 1;");
    expect(text).not.toContain("**bold**");
    expect(text).toContain("item 20"); // not cut: the tab shows the whole description
  });

  it("puts the step number in front of a title only when the title doesn't have it", () => {
    expect(stepLabel(1, "Store")).toBe("1 Store");
    expect(stepLabel(1, "Step 1: Store")).toBe("Step 1: Store");
    expect(stepLabel(1, "bla bla 1")).toBe("bla bla 1");
    expect(stepLabel(1, "Step 10")).toBe("1 Step 10");
  });

  it("says when the plan has no text or no steps", () => {
    writeBinder(dir, "steps-only", [ev("plan", { ...at("09:00"), markdown: "", steps: [{ n: 1, title: "Only step" }], reset: [] })]);
    writeBinder(dir, "text-only", [ev("plan", { ...at("09:00"), markdown: "# Only text", steps: [], reset: [] })]);
    writeBinder(dir, "empty", [ev("plan", { ...at("09:00"), markdown: "", steps: [], reset: [] })]);
    const a = open("steps-only", 20);
    a.press("2");
    expect(a.text()).not.toContain("No plan text."); // the steps are the plan
    expect(a.text()).toContain("revision 1 of 1");
    expect(a.text()).toContain("Only step");
    const e = open("empty", 20);
    e.press("2");
    expect(e.text()).toContain("No plan text.");
    const b = open("text-only", 20);
    b.press("3");
    expect(b.text()).toContain("No steps.");
    expect(b.text()).toContain("Only text · revision 1 of 1 · 0 steps");
    expect(bar(b)).toContain("Steps");
  });
});

describe("Steps tab", () => {
  beforeEach(() => void writeTabBinder(dir));

  const openAll = (v: V) => {
    v.press("3");
    goTo(v, "Copy plan");
    v.press(KEYS.enter);
    goTo(v, "Deviation: Pi's diff helpers");
    v.press(KEYS.enter);
    goTo(v, "Earlier steps");
    v.press(KEYS.enter);
    goTo(v, "Context injection (rev 1)");
    v.press(KEYS.enter);
  };

  for (const width of [80, 120]) {
    it(`shows the steps, an open step with its history and a deviation, and earlier steps, at ${width} columns`, () => {
      const v = open("tabs", 70);
      openAll(v);
      expect(v.text(width)).toMatchSnapshot();
    });

    it(`shows the collapsed tab, at ${width} columns`, () => {
      const v = open("tabs", 40);
      v.press("3");
      expect(v.text(width)).toMatchSnapshot();
    });
  }

  it("lists the steps of the latest revision with status, commit, check and note, and counts done in the title", () => {
    const v = open();
    v.press("3");
    expect(bar(v)).toContain("[Steps (1/5)]");
    const text = v.text(100);
    expect(text).toMatch(/1 Store and tools\s+✓ done\s+a1b2c3d\s+✓ npm test/);
    expect(text).toMatch(/2 Copy plan\s+● in progress\s+✗ npm test/);
    expect(text).toMatch(/3 Session lookup\s+○ pending/);
    expect(text).toMatch(/4 TUI viewer\s+⊘ blocked\s+Needs pi-subagents layout/);
    expect(text).toMatch(/5 Docs\s+✕ cancelled\s+Covered by step 3/);
    expect(text).toMatch(/2 Copy plan .*⇄ 1 *│/);
    expect(text.match(/⇄/g)).toHaveLength(1);
    expect(text).not.toContain("Deviations");
    expect(text).toContain("Earlier steps (1)");
    expect(text).not.toContain("Context injection"); // collapsed
  });

  it("an open step shows description, meta line, and its history from the revision that started it", () => {
    const v = open();
    v.press("3");
    goTo(v, "Copy plan");
    v.press(KEYS.enter);
    const text = v.text();
    expect(text).toContain("Copy steps and their statuses from another binder.");
    expect(text).toContain("● in progress · ✗ npm test");
    expect(text).toContain("▤ Added in plan revision 1");
    expect(text).toContain("● Started");
    expect(text).toContain("Check: npm test");
    expect(text).not.toContain("Check: npm test · step 2"); // the step is the row above
    expect(text).toContain("Finding: Copy drops blocked notes");
    expect(text).toMatch(/Check: npm test\s+❏\s+fail/);
    // history rows open like Timeline entries, without a link back to the step they are in
    goTo(v, "Finding: Copy drops");
    v.press(KEYS.enter);
    expect(v.text()).toContain("A blocked step loses its note");
    expect(v.text()).toContain("→ src/plan.ts:312");
    expect(v.text()).not.toContain("→ step 2");
  });

  it("the deviations of a step are in its history and open like Timeline entries, plus their artifacts", () => {
    const v = open();
    v.press("3");
    goTo(v, "Copy plan");
    v.press(KEYS.enter);
    expect(v.text()).toContain("✗ npm test · ⇄ 1"); // the mark is in the meta line of an open step
    goTo(v, "Deviation: Pi's diff helpers");
    expect(footer(v)).toBe("↑↓ move · Space open · e editor · l binders · p parent");
    v.press(KEYS.enter);
    expect(v.text()).toContain("Planned jsdiff.");
    expect(v.text()).toContain("10:20 · head a1b2c3d+");
    expect(v.text()).toContain("diff-view.png · Plan edits diff");
  });

  it("counts only the active deviations of a step, also of an earlier step", () => {
    const first = ev("deviation", { ...at("09:20"), title: "First", step: 1 });
    const second = ev("deviation", { ...at("09:30"), title: "Second", step: 1 });
    const events = [ev("plan", { ...at("09:00"), markdown: "# P", steps: [{ n: 1, title: "A" }], reset: [] }), first, second];
    writeBinder(dir, "devs", events);
    const v = open("devs", 30);
    v.press("3");
    expect(v.selected()).toMatch(/1 A .*⇄ 2 *│/);
    writeBinder(dir, "devs", [
      ...events,
      ev("update", { ...at("09:40"), about: first.id, action: "cancel", note: "Undone" }),
      ev("plan", { ...at("09:50"), markdown: "# P", steps: [{ n: 1, title: "B" }], reset: [1] }),
    ]);
    goTo(v, "Earlier steps");
    v.press(KEYS.enter);
    expect(v.text()).toMatch(/1 A \(rev 1\) .*⇄ 1 {2}reset in rev 2 *│/);
    expect(v.text()).toMatch(/1 B\s+○ pending *│/); // the step that replaced it starts without
  });

  it("earlier steps hold the old title and the history of the step before the reset", () => {
    const v = open();
    v.press("3");
    goTo(v, "Earlier steps");
    v.press(KEYS.enter);
    expect(v.text()).toMatch(/3 Context injection \(rev 1\)\s+reset in rev 2/);
    goTo(v, "Context injection (rev 1)");
    v.press(KEYS.enter);
    expect(v.text()).toContain("Added in plan revision 1");
    expect(v.text()).toContain("Finding: Hook runs twice");
  });

  it("leaves out Earlier steps when there are none", () => {
    writeBinder(dir, "plain", [ev("plan", { ...at("09:00"), markdown: "# P", steps: [{ n: 1, title: "A" }], reset: [] })]);
    const v = open("plain", 20);
    v.press("3");
    expect(v.text()).not.toContain("Earlier steps");
    expect(v.text()).toContain("▸ 1 A");
  });

  it("caps a long history at the last 8 rows behind `▸ N earlier`", () => {
    const events = [ev("plan", { ...at("09:00"), markdown: "# P", steps: [{ n: 1, title: "A" }], reset: [] })];
    for (let i = 1; i <= 10; i++) events.push(ev("finding", { ...at("10:00"), title: `Finding ${i}`, step: 1 }));
    writeBinder(dir, "history", events);
    const v = open("history", 40);
    v.press("3", KEYS.enter);
    expect(v.text()).toContain("▸ 3 earlier"); // 10 findings and the "Added" row, 8 shown
    expect(v.text()).not.toContain("Finding 2");
    expect(v.text()).toContain("Finding 10");
    goTo(v, "3 earlier");
    v.press(KEYS.enter);
    expect(v.text()).toContain("Added in plan revision 1");
    expect(v.text()).toContain("Finding 1");
  });
});

describe("Findings tab", () => {
  beforeEach(() => void writeTabBinder(dir));

  for (const width of [80, 120]) {
    it(`shows open and blocked findings by default, at ${width} columns`, () => {
      const v = open();
      v.press("4");
      expect(v.text(width)).toMatchSnapshot();
    });

    it(`shows all findings with comments grouped by thread and an open finding's thread, at ${width} columns`, () => {
      const v = open("tabs", 50);
      v.press("4");
      v.press("4");
    showAll(v);
      goTo(v, "Comments: Why not");
      v.press(KEYS.enter);
      goTo(v, "Finding: Copy drops");
      v.press(KEYS.enter);
      expect(v.text(width)).toMatchSnapshot();
    });
  }

  it("counts open and blocked findings in the tab title, and the state filter shows the others", () => {
    const v = open();
    expect(bar(v)).toContain("Findings (4)");
    v.press("4");
    expect(v.text()).not.toContain("Unused import");
    expect(v.text()).toContain("Filter: state open + blocked · 4 of 5 shown");
    showAll(v);
    expect(v.text()).toContain("Unused import");
    expect(v.text()).not.toContain("Filter:"); // every state: no filter
    expect(bar(v)).toContain("Findings (4)"); // the count is of the findings that need action
    v.press("f", "s", KEYS.escape); // open
    expect(v.text()).toContain("state open");
    expect(v.text()).not.toContain("Unused import");
    v.press("f", "s", "s", "s", KEYS.escape); // cancelled
    expect(v.text()).toContain("Unused import");
    expect(v.text()).toContain("state cancelled");
    v.press("f", "s", KEYS.escape); // around to the start: open and blocked again
    expect(v.text()).toContain("state open + blocked");
    expect(v.text()).not.toContain("Unused import");
  });

  it("labels outside findings Comment, groups them by thread, and shows the thread of a finding", () => {
    const v = open();
    v.press("4");
    showAll(v);
    expect(v.text()).toContain("✉ Comments: Why not a lock file?");
    expect(v.text()).toContain("2 comments · 1 open");
    goTo(v, "Comments: Why not");
    v.press(KEYS.enter);
    expect(v.text()).toContain("Comment: Why not a lock file?");
    expect(v.text()).toContain("Comment: O_EXCL is not safe on NFS");
    expect(v.text()).toContain("Comment: Typo in the README"); // another thread, one comment: no group
    goTo(v, "Finding: Copy drops");
    v.press(KEYS.enter);
    expect(v.text()).toContain("Reply: Which notes exactly?");
    expect(v.text()).toContain("⊘ Blocked");
    goTo(v, "Reply: Which");
    v.press(KEYS.enter);
    expect(v.text()).toContain("Which notes exactly?");
  });

  it("caps a thread at the last 8 updates", () => {
    const finding = ev("finding", { ...at("09:00"), title: "Chatty" });
    const events = [finding];
    for (let i = 1; i <= 10; i++) events.push(ev("update", { ...at("10:00"), about: finding.id, action: "reply", note: `Message ${i}` }));
    writeBinder(dir, "chatty", events);
    const v = open("chatty", 40);
    v.press("4");
    goTo(v, "Chatty");
    v.press(KEYS.enter);
    expect(v.text()).toContain("▸ 2 earlier");
    expect(v.text()).not.toContain("Message 2");
    expect(v.text()).toContain("Message 10");
    goTo(v, "2 earlier");
    v.press(KEYS.enter);
    expect(v.text()).toContain("Message 1");
  });

  it("says so when there are no findings or none needs action", () => {
    writeBinder(dir, "empty-f", [ev("note", { title: "x" })]);
    const none = open("empty-f", 20);
    none.press("4");
    expect(none.text()).toContain("No findings.");
    const f = ev("finding", { title: "Resolved one" });
    writeBinder(dir, "resolved-f", [f, ev("update", { about: f.id, action: "resolve" })]);
    const v = open("resolved-f", 20);
    v.press("4");
    expect(v.text()).toContain("Nothing needs action.");
    expect(bar(v)).toContain("Findings (0)");
  });
});

describe("header title", () => {
  const title = (v: V) => v.render(100)[0]!.replace(/^╭─ /, "").replace(/ ─+╮$/, "");

  it("is the repo name, the branch and the PR number, leaving out what is missing", () => {
    writeBinder(dir, "all", [ev("meta", { ...at("09:00"), key: "branch", value: "feat/x" }), ev("meta", { ...at("09:01"), key: "pr", value: "https://github.com/ak/proj/pull/7", number: 7 })], { repo_name: "proj" });
    expect(title(open("all", 20))).toBe("proj · feat/x · PR #7");
    writeBinder(dir, "repo-only", [ev("note", { ...at("09:00"), title: "x" })], { repo_name: "proj" });
    expect(title(open("repo-only", 20))).toBe("proj");
    writeBinder(dir, "branch-only", [ev("meta", { ...at("09:00"), key: "branch", value: "main" })], { repo_name: "proj" });
    expect(title(open("branch-only", 20))).toBe("proj · main");
  });

  it("falls back to `binder` without a repo name", () => {
    writeBinder(dir, "nameless", [ev("meta", { ...at("09:00"), key: "branch", value: "main" })], { repo_name: "" });
    expect(title(open("nameless", 20))).toBe("binder · main");
    writeBinder(dir, "no-manifest", [ev("note", { ...at("09:00"), title: "x" })], null);
    expect(title(open("no-manifest", 20))).toBe("binder");
  });
});

describe("Artifacts tab", () => {
  beforeEach(() => void writeTabBinder(dir));

  it("shows the size of an open artifact once, in the preview", () => {
    const v = open("tabs", 40);
    v.press("5", KEYS.enter);
    const text = v.text();
    expect(text.match(/\b120 B\b/g)).toHaveLength(1);
    expect(text).toMatch(/10:00\s*│/);
  });

  for (const width of [80, 120]) {
    it(`lists artifacts with caption, size and owning event, at ${width} columns`, () => {
      const v = open();
      v.press("5");
      expect(v.text(width)).toMatchSnapshot();
    });

    it(`opens a text artifact to its first lines and an image to a text line without image support, at ${width} columns`, () => {
      const v = open("tabs", 40);
      v.press("5", KEYS.enter);
      goTo(v, "diff-view.png");
      v.press(KEYS.enter);
      expect(v.text(width)).toMatchSnapshot();
    });
  }

  it("has no markers, and Enter shows the first lines or the preview", () => {
    const v = open();
    v.press("5");
    expect(v.text()).not.toMatch(/[▸▾]/);
    expect(footer(v)).toBe("↑↓ move · Space first lines · e editor · o open · r reveal · y copy path");
    v.press(KEYS.enter);
    expect(v.text()).toContain("test line 1");
    expect(v.text()).toContain("▸ 10 more lines"); // size and path, then 20 lines: the first 12 show
    expect(v.text()).toContain("→ Check: npm test · step 2");
    expect(v.text()).not.toMatch(/▸ ❏|▾ ❏/);
    goTo(v, "diff-view.png");
    expect(footer(v)).toBe("↑↓ move · Space preview · o open · r reveal · y copy path");
  });

  it("shows an image inline when the terminal supports it", () => {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
    const v = open();
    v.press("5");
    goTo(v, "diff-view.png");
    v.press(KEYS.enter);
    const lines = v.render(80);
    expect(lines.some((l) => l.includes("\x1b_G"))).toBe(true);
    for (const line of lines) expect(visibleWidth(line)).toBe(80);
    // the name is an OSC 8 link to the file
    expect(lines.join("\n")).toContain("\x1b]8;;file://");
  });

  it("does not count the empty line after a final newline as a line", () => {
    const name = "dddddddddddd-ten.txt";
    writeBinder(dir, "ten", [ev("note", { ...at("10:00"), title: "Ten lines", artifacts: [{ path: `artifacts/${name}`, caption: "Ten", size: 60 }] })]);
    writeArtifact(dir, "ten", name, Array.from({ length: 10 }, (_, i) => `ten line ${i + 1}\n`).join(""));
    const v = open("ten", 60);
    v.press("5", KEYS.enter);
    expect(v.text()).toContain("ten line 10");
    expect(v.text()).not.toContain("more line");
  });

  describe("a screenshot of real size", () => {
    const BIG = "cccccccccccc-screen.png";
    beforeEach(() => {
      writeBinder(dir, "big", [ev("note", { ...at("10:00"), title: "Screenshot", artifacts: [{ path: `artifacts/${BIG}`, caption: "Full screen", size: 33 }] })]);
      writeArtifact(dir, "big", BIG, pngOfSize(1600, 1000));
    });
    const preview = (rows: number) => {
      const v = open("big", rows);
      v.press("5", KEYS.enter);
      return v;
    };

    it("fits the 12-line limit with the size and path lines: the image is there, nothing is cut", () => {
      setCapabilities({ images: "iterm2", trueColor: true, hyperlinks: false });
      const v = preview(40);
      const lines = v.render(80);
      const image = lines.findIndex((l) => l.includes("\x1b]1337;File="));
      const path = lines.findIndex((l) => l.includes(`artifacts/${BIG}`));
      expect(image).toBeGreaterThan(0);
      expect(image - path).toBe(10); // nine blank lines and the line that draws the image
      expect(v.text()).not.toContain("more line");
      for (const line of lines) expect(visibleWidth(line)).toBe(80);
    });

    it("with Kitty the image starts on its first line and the rows below the preview stay free", () => {
      setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
      const v = preview(40);
      const lines = v.render(80);
      const image = lines.findIndex((l) => l.includes("\x1b_G"));
      const path = lines.findIndex((l) => l.includes(`artifacts/${BIG}`));
      expect(image - path).toBe(1);
      const meta = lines.findIndex((l) => l.includes("→ Note: Screenshot"));
      expect(meta - image).toBeGreaterThanOrEqual(10); // the image's ten rows end before the next row
      expect(v.text()).not.toContain("more line");
    });

    for (const images of ["kitty", "iterm2"] as const) {
      it(`shows the image only when all of it is on screen (${images})`, () => {
        setCapabilities({ images, trueColor: true, hyperlinks: false });
        const sequence = images === "kitty" ? "\x1b_G" : "\x1b]1337;File=";
        const cut = preview(20).render(80); // 12 body lines: the head and the 12 lines of the preview do not fit
        expect(cut.some((l) => l.includes(sequence))).toBe(false);
        for (const line of cut) expect(visibleWidth(line)).toBe(80);
        const whole = preview(30).render(80);
        expect(whole.some((l) => l.includes(sequence))).toBe(true);
      });
    }

    it("leaves out an image whose top is scrolled off, although the line that draws it (iTerm2) is on screen", () => {
      setCapabilities({ images: "iterm2", trueColor: true, hyperlinks: false });
      const v = preview(17); // 9 body lines: the image never fits
      v.press("G");
      const lines = v.render(80);
      expect(lines.some((l) => l.includes("\x1b]1337;File="))).toBe(false);
      for (const line of lines) expect(visibleWidth(line)).toBe(80);
    });
  });

  it("says when the file is missing or binary, and when there are no artifacts", () => {
    const events = [
      ev("note", { title: "Gone", artifacts: [{ path: "artifacts/cccccccccccc-gone.txt", caption: "missing", size: 5 }] }),
      ev("note", { title: "Bin", artifacts: [{ path: "artifacts/dddddddddddd-blob.bin", size: 4 }] }),
    ];
    writeBinder(dir, "odd", events);
    writeArtifact(dir, "odd", "dddddddddddd-blob.bin", Buffer.from([1, 2, 0, 3]));
    const v = open("odd", 30);
    v.press("5", KEYS.enter);
    expect(v.text()).toContain("(file missing)");
    v.press(KEYS.enter, KEYS.down);
    goTo(v, "blob.bin");
    v.press(KEYS.enter);
    expect(v.text()).toContain("(binary file)");
    writeBinder(dir, "none", [ev("note", { title: "x" })]);
    const n = open("none", 20);
    n.press("5");
    expect(n.text()).toContain("No artifacts.");
  });
});

describe("Records tab", () => {
  const user = { kind: "human", name: "User" };
  const writeRecords = () => {
    const lockFile = ev("decision", { ...at("09:10"), title: "Use a lock file", body: "Simple." });
    const cancelled = ev("note", { ...at("09:20"), title: "Wrong note" });
    writeBinder(dir, "records", [
      ev("note", { ...at("09:00"), title: "NFS is slow here" }),
      lockFile,
      ev("requirement", { ...at("09:15"), title: "Works offline", author: user }),
      cancelled,
      ev("update", { ...at("09:25"), about: cancelled.id, action: "cancel", note: "Not true" }),
      ev("decision", { ...at("09:30"), title: "Use O_EXCL", body: "No lock file is left behind.", replaces: lockFile.id }),
      ev("deviation", { ...at("09:40"), title: "Fixed a crash on the way" }),
      ev("pr", { ...at("09:50"), title: "Store", url: "https://github.com/ak/pi-binder/pull/7" }),
    ]);
  };

  for (const width of [80, 120]) {
    it(`shows the active records by type, at ${width} columns`, () => {
      writeRecords();
      const v = open("records", 30);
      v.press("6");
      expect(v.text(width)).toMatchSnapshot();
    });
  }

  it("starts with the active records; the state filter shows the others, under their headings", () => {
    writeRecords();
    const v = open("records", 40);
    v.press("6");
    expect(v.text()).toContain("Filter: state active · 5 of 7 shown");
    expect(v.text()).not.toContain("Use a lock file");
    expect(v.text()).not.toContain("Wrong note");
    expect(footer(v)).not.toContain("clear filter"); // the default is not a filter to clear
    v.press("f", "c", KEYS.escape);
    expect(v.text()).toMatch(/Decisions\s+│\n.*Use a lock file\s+replaced/);
    expect(v.text()).toMatch(/Wrong note\s+cancelled/);
    v.press("/", ..."offline", KEYS.enter);
    expect(v.text()).toContain("Requirements");
    expect(v.text()).not.toContain("Decisions"); // no heading without records
  });

  it("a replaced record links to the record that replaced it, and back", () => {
    writeRecords();
    const v = open("records", 40);
    v.press("6");
    goTo(v, "Decision: Use O_EXCL");
    v.press(KEYS.enter);
    goTo(v, "→ replaces decision: Use a lock file");
    v.press(KEYS.enter); // hidden by the default filter
    expect(bar(v)).toContain("[Records");
    expect(status(v)).toBe("Filter cleared");
    expect(v.selected()).toContain("▾ ◈ Decision: Use a lock file");
    goTo(v, "→ replaced by decision: Use O_EXCL");
    v.press(KEYS.enter);
    expect(v.selected()).toContain("▾ ◈ Decision: Use O_EXCL");
  });

  it("a link to a record that the current tab does not show opens it here", () => {
    const decision = ev("decision", { ...at("09:00"), title: "Use O_EXCL", body: "Why." });
    writeBinder(dir, "cited", [ev("plan", { ...at("08:00"), markdown: "# P", steps: [{ n: 1, title: "A" }], reset: [] }), decision, ev("deviation", { ...at("09:10"), title: "Other way", step: 1, cites: [decision.id] })]);
    const v = open("cited", 40);
    v.press("3", KEYS.enter);
    goTo(v, "Deviation: Other way");
    v.press(KEYS.enter);
    goTo(v, "→ cites decision: Use O_EXCL");
    v.press(KEYS.enter);
    expect(bar(v)).toContain("[Records");
    expect(v.selected()).toContain("▾ ◈ Decision: Use O_EXCL");
    v.press(KEYS.left);
    expect(bar(v)).toContain("[Steps");
  });

  it("keeps the open record and the selection when another record leaves the list on a refresh", () => {
    const first = ev("deviation", { ...at("09:20"), title: "First deviation", body: "First text." });
    const second = ev("deviation", { ...at("09:30"), title: "Second deviation", body: "Second text." });
    writeBinder(dir, "devs", [first, second]);
    const v = open("devs", 30);
    v.press("6");
    goTo(v, "Second deviation");
    v.press(KEYS.enter);
    writeBinder(dir, "devs", [first, second, ev("update", { ...at("09:40"), about: first.id, action: "cancel", note: "Undone" })]);
    v.press("x");
    expect(v.text()).not.toContain("First deviation");
    expect(v.selected()).toContain("▾ ⇄ Deviation: Second deviation");
    expect(v.text()).toContain("Second text.");
  });

  it("says so when there are no records or none is active", () => {
    writeBinder(dir, "no-records", [ev("finding", { title: "x" })]);
    const none = open("no-records", 20);
    none.press("6");
    expect(none.text()).toContain("No records.");
    const note = ev("note", { title: "x" });
    writeBinder(dir, "cancelled-records", [note, ev("update", { about: note.id, action: "cancel", note: "no" })]);
    const v = open("cancelled-records", 20);
    v.press("6");
    expect(v.text()).toContain("Nothing matches.");
  });
});

describe("❏ markers", () => {
  it("marks a collapsed row that has artifacts, `❏ 2` for more than one, outside the Timeline", () => {
    const events = [
      ev("finding", { ...at("10:00"), title: "With one", artifacts: [{ path: "artifacts/aaaaaaaaaaaa-a.txt", size: 1 }] }),
      ev("finding", { ...at("10:01"), title: "With two", artifacts: [{ path: "artifacts/aaaaaaaaaaaa-a.txt", size: 1 }, { path: "artifacts/bbbbbbbbbbbb-b.txt", size: 1 }] }),
    ];
    writeBinder(dir, "marks", events);
    const v = open("marks", 30);
    v.press("4");
    expect(v.text()).toMatch(/With one\s+❏\s+open/);
    expect(v.text()).toMatch(/With two\s+❏ 2\s+open/);
    expect(v.text()).not.toContain("a.txt"); // artifacts are inside the open row here
    goTo(v, "With two");
    v.press(KEYS.enter);
    expect(v.text()).toContain("a.txt");
    expect(v.text()).toContain("b.txt");
    // the Timeline shows them as child rows instead and has no marker
    v.press("1");
    expect(v.text()).toContain("a.txt");
    expect(v.text()).not.toMatch(/With one\s+❏/);
  });
});

describe("links", () => {
  beforeEach(() => void writeTabBinder(dir));

  it("→ step N: the Steps tab with the step selected and open; ← goes back to the link, and the footer says so", () => {
    const v = open("tabs", 20);
    goTo(v, "Finding: Copy drops");
    v.press(KEYS.enter);
    goTo(v, "→ step 2 Copy plan");
    expect(footer(v)).toBe("↑↓ move · Enter go to step · p parent");
    v.press(KEYS.enter);
    expect(bar(v)).toContain("[Steps (1/5)]");
    expect(v.selected()).toContain("▾ 2 Copy plan");
    expect(footer(v)).toBe("← back · ↑↓ move · Space collapse · e editor · l binders");
    // near the top of the view
    expect(v.render(80)[3]).toContain("▌");
    v.press(KEYS.left);
    expect(bar(v)).toContain("[Timeline]");
    expect(v.selected()).toContain("→ step 2 Copy plan");
    expect(footer(v)).toBe("→ forward · ↑↓ move · Enter go to step · p parent");
    expect(v.done).not.toHaveBeenCalled();
    v.press(KEYS.escape);
    expect(v.done).toHaveBeenCalledTimes(1);
  });

  it("→ step N of a reset step: Earlier steps, opened", () => {
    const v = open();
    goTo(v, "Finding: Hook runs twice");
    v.press(KEYS.enter);
    goTo(v, "→ step 3 Context injection");
    v.press(KEYS.enter);
    expect(bar(v)).toContain("[Steps (1/5)]");
    expect(v.selected()).toContain("▾ 3 Context injection (rev 1)");
    expect(v.text()).toContain("▾ Earlier steps (1)");
    expect(v.text()).toContain("Added in plan revision 1");
    v.press(KEYS.left);
    expect(v.selected()).toContain("→ step 3 Context injection");
  });

  it("→ event in the current tab goes to its entry, opened when it has more to show; ← comes back", () => {
    const v = open();
    goTo(v, "Cancelled finding: Unused import");
    v.press(KEYS.enter);
    goTo(v, "→ finding: Unused import");
    v.press(KEYS.enter);
    expect(bar(v)).toContain("[Timeline]");
    expect(v.selected()).toContain("⚑ Finding: Unused import");
    expect(footer(v)).toMatch(/^← back · /);
    v.press(KEYS.left);
    expect(v.selected()).toContain("→ finding: Unused import");
  });

  it("→ event that this tab does not show goes to its own tab; a finding hidden by the filter clears it", () => {
    const v = open();
    v.press("3");
    goTo(v, "Copy plan");
    v.press(KEYS.enter);
    goTo(v, "Deviation: Pi's diff helpers");
    v.press(KEYS.enter);
    goTo(v, "→ cites finding: Unused import");
    v.press(KEYS.enter);
    expect(bar(v)).toContain("[Findings (4)]");
    expect(status(v)).toBe("Filter cleared");
    expect(v.selected()).toContain("▾ ⚑ Finding: Unused import");
    expect(v.text()).not.toContain("Filter:"); // cleared: every state shows
    expect(footer(v)).toMatch(/^← back · /);
    v.press(KEYS.left);
    expect(bar(v)).toContain("[Steps (1/5)]");
    expect(v.selected()).toContain("→ cites finding: Unused import");
    expect(status(v)).toBe("");
  });

  it("a finding that the filter shows does not clear it", () => {
    const f = ev("finding", { ...at("10:00"), title: "Target", body: "Text." });
    writeBinder(dir, "visible", [f, ev("note", { ...at("10:01"), title: "Citing", cites: [f.id] })]);
    const v = open("visible", 30);
    goTo(v, "Note: Citing");
    v.press(KEYS.enter, KEYS.down, KEYS.enter);
    expect(v.selected()).toContain("▾ ⚑ Finding: Target"); // the Timeline shows it: no tab change
    expect(bar(v)).toContain("[Timeline]");
    expect(status(v)).toBe("");
  });

  it("→ plan edits, revision N: Plan edits at that revision; [ / ] move; ← goes back to the link", () => {
    const v = open();
    goTo(v, "Plan revision 1");
    v.press(KEYS.enter);
    goTo(v, "→ plan edits, revision 1");
    v.press(KEYS.enter);
    expect(bar(v)).toContain("[Plan]");
    expect(v.text()).toContain("Plan edits · revision 1 of 2");
    expect(footer(v)).toBe("← back · = newer · r reset plan to this · e editor · Esc close");
    v.press("=");
    expect(v.text()).toContain("Plan edits · revision 2 of 2");
    v.press(KEYS.left);
    expect(bar(v)).toContain("[Timeline]");
    expect(v.selected()).toContain("→ plan edits, revision 1");
    v.press("2");
    expect(v.text()).not.toContain("Plan edits"); // the Plan tab is back to the plan
  });

  it("→ file:line opens the editor on Enter, and says so when the file is missing", () => {
    const v = open();
    goTo(v, "Finding: Copy drops");
    v.press(KEYS.enter);
    goTo(v, "→ src/plan.ts:312");
    expect(footer(v)).toBe("↑↓ move · Enter open in editor · y copy path · r reveal · p parent");
    v.press(KEYS.enter);
    expect(status(v)).toBe("File not found: /work/pi-binder/src/plan.ts"); // relative to the manifest's cwd
    expect(v.selected()).toContain("→ src/plan.ts:312");
    expect(footer(v)).not.toContain("Esc");
  });

  it("→ link to a web page opens with the OS opener", () => {
    writeBinder(dir, "pr", [ev("meta", { ...at("09:00"), key: "pr", value: "https://github.com/ak/pi-binder/pull/7", number: 7 })]);
    const v = open("pr", 20);
    v.press(KEYS.enter);
    goTo(v, "→ https://github.com");
    expect(footer(v)).toBe("↑↓ move · Enter open link · p parent");
    v.press(KEYS.enter);
    expect(status(v)).toBe(""); // the default test system runs nothing and reports success
  });

  it("an artifact's event link goes to the Timeline and ← comes back to the Artifacts tab", () => {
    const v = open();
    v.press("5", KEYS.enter);
    goTo(v, "→ Check: npm test");
    v.press(KEYS.enter);
    expect(bar(v)).toContain("[Timeline]");
    expect(v.selected()).toContain("▾ ✗ Check: npm test");
    expect(footer(v)).toMatch(/^← back · /);
    v.press(KEYS.left);
    expect(bar(v)).toContain("[Artifacts (2)]");
    expect(v.selected()).toContain("→ Check: npm test");
  });

  it("switching tabs keeps the jumps; opening the list forgets them", () => {
    const v = open();
    goTo(v, "Finding: Copy drops");
    v.press(KEYS.enter);
    goTo(v, "→ step 2 Copy plan");
    v.press(KEYS.enter);
    v.press("1");
    expect(bar(v)).toContain("[Timeline]");
    expect(footer(v)).toMatch(/^← back · /);
    v.press("l");
    expect(v.viewer.current).toBe("list");
    v.press(KEYS.escape);
    expect(v.viewer.current).toBe("binder");
    expect(footer(v)).not.toContain("← back");
    expect(footer(v)).not.toContain("→ forward");
    v.press(KEYS.left);
    expect(v.done).not.toHaveBeenCalled();
    v.press(KEYS.escape);
    expect(v.done).toHaveBeenCalledTimes(1);
  });

  it("a link that selects a row that the thread cap hides shows it", () => {
    const f = ev("finding", { ...at("09:00"), title: "Chatty", body: "Text." });
    const events = [f];
    for (let i = 1; i <= 10; i++) events.push(ev("update", { ...at("10:00"), about: f.id, action: "reply", note: `Message ${i}` }));
    writeBinder(dir, "chatty2", events);
    const v = open("chatty2", 40);
    goTo(v, "Reply on finding: Chatty"); // the first reply, in the Timeline
    v.press(KEYS.enter, KEYS.down, KEYS.enter);
    expect(v.selected()).toContain("▾ ⚑ Finding: Chatty");
  });
});

describe("links between binders", () => {
  it("copied_from: the other binder's Timeline with the copied revision selected; ← comes back", () => {
    const fixture = writeTabBinder(dir, "tabs");
    const copy = [
      ev("plan", { ...at("12:00"), markdown: "# Copy", steps: [{ n: 1, title: "A" }], reset: [], copied_from: { root_session: "tabs", id: fixture.ids.plan2 } }),
    ];
    writeBinder(dir, "copy-1", copy);
    const v = open("copy-1", 40);
    goTo(v, "Plan revision 1");
    v.press(KEYS.enter);
    goTo(v, "→ copied from binder tabs");
    expect(footer(v)).toBe("↑↓ move · Enter go to binder · p parent");
    v.press(KEYS.enter);
    expect(v.render(100)[0]).toContain("feat/binder-viewer");
    expect(v.selected()).toContain("Plan revision 2");
    expect(footer(v)).toMatch(/^← back · /);
    v.press(KEYS.left);
    expect(v.render(100)[0]).not.toContain("feat/binder-viewer");
    expect(v.selected()).toContain("→ copied from binder tabs");
    expect(v.done).not.toHaveBeenCalled();
  });

  it("forked_from goes to the other binder; ← comes back; a binder that does not exist shows an error", () => {
    writeTabBinder(dir, "tabs");
    writeBinder(dir, "child", [ev("note", { ...at("12:00"), title: "n" })], { forked_from: "tabs" });
    const v = open("child", 40);
    expect(v.text()).toContain("Forked from binder tabs");
    goTo(v, "Forked from binder");
    v.press(KEYS.enter, KEYS.down, KEYS.enter);
    expect(v.render(100)[0]).toContain("feat/binder-viewer");
    expect(bar(v)).toContain("[Timeline]");
    v.press(KEYS.left);
    expect(v.selected()).toContain("→ binder tabs");

    writeBinder(dir, "orphan", [ev("note", { ...at("12:00"), title: "n" })], { forked_from: "nowhere" });
    const orphan = open("orphan", 40);
    goTo(orphan, "Forked from binder nowhere");
    orphan.press(KEYS.enter, KEYS.down, KEYS.enter);
    expect(status(orphan)).toBe("That binder was not found.");
    expect(footer(orphan)).not.toContain("← back"); // no jump happened
    expect(orphan.done).not.toHaveBeenCalled();
  });

  it("a jump into another binder whose Timeline has a search that hides the target clears it: `Filter cleared`", () => {
    const fixture = writeTabBinder(dir, "tabs");
    writeBinder(dir, "copy-5", [ev("plan", { ...at("12:00"), markdown: "# Copy", steps: [], reset: [], copied_from: { root_session: "tabs", id: fixture.ids.plan2 } })]);
    const v = open("copy-5", 40);
    goTo(v, "Plan revision 1");
    v.press(KEYS.enter);
    goTo(v, "→ copied from");
    v.press(KEYS.enter);
    expect(v.selected()).toContain("Plan revision 2");
    v.press("/", ..."zzz", KEYS.enter); // in the other binder: nothing matches
    expect(v.text()).toContain("Nothing matches.");
    v.press(KEYS.left); // back to the link in copy-5
    expect(v.selected()).toContain("→ copied from");
    v.press(KEYS.enter); // the other binder again: its Timeline still has the search
    expect(v.render(100)[0]).toContain("feat/binder-viewer");
    expect(status(v)).toBe("Filter cleared");
    expect(v.selected()).toContain("Plan revision 2");
    expect(v.text()).not.toContain("Filter:");
  });

  it("← back through two jumps: another binder, then a tab", () => {
    const fixture = writeTabBinder(dir, "tabs");
    writeBinder(dir, "copy-2", [ev("plan", { ...at("12:00"), markdown: "# Copy", steps: [], reset: [], copied_from: { root_session: "tabs", id: fixture.ids.plan1 } })]);
    const v = open("copy-2", 50);
    goTo(v, "Plan revision 1");
    v.press(KEYS.enter);
    goTo(v, "→ copied from");
    v.press(KEYS.enter);
    // in the other binder: follow a step link to its Steps tab
    goTo(v, "Finding: Copy drops");
    v.press(KEYS.enter);
    goTo(v, "→ step 2 Copy plan");
    v.press(KEYS.enter);
    expect(bar(v)).toContain("[Steps (1/5)]");
    v.press(KEYS.left);
    expect(bar(v)).toContain("[Timeline]");
    expect(v.render(100)[0]).toContain("feat/binder-viewer");
    expect(v.selected()).toContain("→ step 2 Copy plan");
    v.press(KEYS.left);
    expect(v.render(100)[0]).not.toContain("feat/binder-viewer");
    expect(v.selected()).toContain("→ copied from");
  });
});

describe("links in both directions", () => {
  it("a tab switch in the other binder keeps the way back to the binder you came from, and in the first one keeps the way forward", () => {
    const fixture = writeTabBinder(dir, "tabs");
    writeBinder(dir, "copy-3", [ev("plan", { ...at("12:00"), markdown: "# Copy", steps: [], reset: [], copied_from: { root_session: "tabs", id: fixture.ids.plan2 } })]);
    const v = open("copy-3", 40);
    goTo(v, "Plan revision 1");
    v.press(KEYS.enter);
    goTo(v, "→ copied from");
    v.press(KEYS.enter);
    v.press("3");
    expect(bar(v)).toContain("[Steps (1/5)]");
    expect(footer(v)).toMatch(/^← back · /);
    v.press(KEYS.left);
    expect(v.render(100)[0]).not.toContain("feat/binder-viewer");
    expect(v.selected()).toContain("→ copied from");
    expect(v.done).not.toHaveBeenCalled();
    // in the first binder a tab switch keeps the way forward
    v.press("2");
    expect(footer(v)).toMatch(/^→ forward · /);
    v.press(KEYS.right);
    expect(v.render(100)[0]).toContain("feat/binder-viewer");
    expect(bar(v)).toContain("[Steps (1/5)]");
  });

  it("a binder shows `Linked from binder X` for forks and plan copies, and follows them", () => {
    writeTabBinder(dir, "tabs");
    writeBinder(dir, "fork", [ev("meta", { ...at("12:00"), key: "branch", value: "feat/fork" })], { forked_from: "tabs", started_at: "2025-12-17T09:00:00.000Z" });
    const copied = (time: string, n: number) => ev("plan", { ...at(time), markdown: "# Copy", steps: [{ n, title: "A" }], reset: [], copied_from: { root_session: "tabs", id: "pln_X" } });
    writeBinder(dir, "copy-4", [copied("12:00", 1), copied("12:01", 2)], { started_at: "2025-12-18T09:00:00.000Z" });
    writeBinder(dir, "unrelated", [ev("note", { title: "x" })]);
    const v = open("tabs", 60);
    const text = v.text();
    expect(text).toContain("Linked from binder copy-4 · copied this plan"); // once, although the plan was copied twice
    expect(text.match(/Linked from binder copy-4/g)).toHaveLength(1);
    expect(text).toContain("Linked from binder fork · forked from this one · feat/fork");
    expect(text).not.toContain("unrelated");
    expect(text.indexOf("Linked from binder fork")).toBeLessThan(text.indexOf("Branch: feat/binder-viewer"));
    goTo(v, "Linked from binder fork");
    v.press(KEYS.enter);
    expect(footer(v)).toContain("Space collapse");
    v.press(KEYS.down);
    expect(footer(v)).toBe("↑↓ move · Enter go to binder · p parent");
    v.press(KEYS.enter);
    expect(v.render(100)[0]).toContain("feat/fork");
    expect(v.text()).toContain("Forked from binder tabs"); // and back
    expect(footer(v)).toMatch(/^← back · /);
    v.press(KEYS.left);
    expect(v.render(100)[0]).toContain("feat/binder-viewer");
    expect(v.selected()).toContain("→ binder fork");
  });
});

describe("width safety", () => {
  const wide = () => {
    const finding = ev("finding", {
      ...at("10:05"),
      title: "競合状態：二つのセッションが同時にマニフェストを作成する 🔥 and a long English tail to make it wrap around",
      body: "本文です。日本語と emoji 🎉🎉🎉 の混在。",
      severity: "P1",
      step: 1,
      author: { kind: "agent", name: "レビュー担当🤖" },
      artifacts: [{ path: "artifacts/dddddddddddd-スクリーンショット.png", caption: "スクリーンショット 📸 全画面", size: PNG.length }],
    });
    return [
      ev("plan", { ...at("09:00"), markdown: "# 日本語の計画 🎉\n\n本文 with `code` and a very long line that has to wrap because it is longer than forty columns.\n\n- 項目一\n- 項目二", steps: [{ n: 1, title: "ストアとツール 🛠️ with a rather long English title as well", description: "説明文です。" }, { n: 12, title: "日本語" }], reset: [] }),
      ev("update", { ...at("09:10"), step: 1, action: "block", note: "ブロック：理由 🚧" }),
      ev("plan", { ...at("09:30"), markdown: "# 日本語の計画 🎉\n\n本文 changed", steps: [{ n: 1, title: "ストアとツール 🛠️ renamed" }, { n: 12, title: "日本語" }], reset: [1] }),
      finding,
      ev("update", { ...at("10:10"), about: finding.id, action: "reply", note: "返信です 🙏", author: { kind: "human", name: "田中太郎" } }),
      ev("finding", { ...at("10:20"), title: "コメント 💬", source: "github", external_id: "1", thread: "t", author: { kind: "human", name: "アリス" } }),
      ev("finding", { ...at("10:21"), title: "返信コメント", source: "github", external_id: "2", thread: "t", author: { kind: "human", name: "ボブ" } }),
      ev("deviation", { ...at("10:30"), title: "逸脱：別の方法 🔀", body: "理由です。", step: 12 }),
    ];
  };

  for (const width of [40, 80, 120]) {
    for (const images of [null, "kitty"] as const) {
      it(`keeps every line exactly ${width} columns wide on every tab, open and selected${images ? ", with an inline image and links" : ""}`, () => {
        setCapabilities({ images, trueColor: true, hyperlinks: images !== null });
        writeBinder(dir, "wide", wide(), { repo_name: "リポジトリ" });
        writeArtifact(dir, "wide", "dddddddddddd-スクリーンショット.png", PNG);
        const v = makeViewer(dir, { view: "binder", rootId: "wide" }, { rows: 60, currentRootId: "wide" });
        const check = (what: string) => {
          for (const [i, line] of v.render(width).entries()) expect(visibleWidth(line), `${what}, line ${i}: ${JSON.stringify(line)}`).toBe(width);
        };
        const openRows = (needles: string[]) => {
          for (const needle of needles) {
            goTo(v, needle);
            v.press(KEYS.enter);
            check(`after opening ${needle}`);
          }
        };
        v.press("2");
        check("plan");
        v.press("d");
        check("plan edits");
        v.press("-");
        check("plan edits, revision 1");
        v.press(KEYS.escape, "3");
        check("steps");
        openRows(["ストアとツール 🛠️ renamed", "日本語", "逸脱", "Earlier steps"]);
        goTo(v, "reset in rev");
        v.press(KEYS.enter);
        check("earlier step open");
        v.press("4");
        check("findings");
        openRows(["競合状態"]);
        showAll(v);
        check("findings, all");
        goTo(v, "Comments");
        v.press(KEYS.enter);
        check("comments open");
        v.press("5");
        check("artifacts");
        v.press(KEYS.enter);
        check("artifact open");
        v.press("6");
        check("records");
        openRows(["逸脱"]);
        v.press("1");
        check("timeline");
      });
    }
  }
});

describe("fixture sanity", () => {
  it("has the ids that the tests rely on", () => {
    const { ids } = tabFixture();
    expect(Object.values(ids).every((id) => typeof id === "string")).toBe(true);
  });
});
