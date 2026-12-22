import { appendFileSync, rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assistantEntry, jsonl, makeWorld, userEntry } from "./session-fixtures.ts";
import type { World } from "./session-fixtures.ts";
import { at, ev, goTo, KEYS, makeViewer, writeBinder } from "./tui-helpers.ts";
import { writeChild } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = makeWorld();
});
afterEach(() => rmSync(w.tmp, { recursive: true, force: true }));

const open = (rows = 60) => makeViewer(w.storage, { view: "binder", rootId: "root-1" }, { rows, currentRootId: "root-1" });
const footer = (v: ReturnType<typeof makeViewer>): string => v.text().split("\n").at(-2)!.replace(/^│ ?/, "").replace(/ *│$/, "");
const status = (v: ReturnType<typeof makeViewer>): string => v.text().split("\n").at(-3)!.replace(/^│ ?/, "").replace(/ *│$/, "");

describe("user messages in the Timeline", () => {
  it("merges them with the events by time: events keep file order, a message goes before the first event that is not older", () => {
    const rows = open(80)
      .text()
      .split("\n")
      .map((l) => /(?:Message|Task for \S+|Steer for \S+|Decision|Deviation|Note|Finding): .+?(?=\s{2,}|\s*│$)/.exec(l)?.[0])
      .filter((l) => l !== undefined);
    expect(rows).toEqual([
      "Message: Please add a lock to the manifest",
      "Decision: Use a lock file",
      "Deviation: Pi's helpers instead of jsdiff",
      "Message: actually try jsdiff and keep the old output",
      "Note: jsdiff it is",
      "Task for subagent:aaa1: Review the diff in src/store.ts",
      "Finding: Race in manifest create",
      "Steer for subagent:aaa1: also check the tests",
      "Steer for subagent:aaa1: stop after one finding",
      "Note: From a session that is gone",
      "Task for subagent:bbb2: Summarize the plan",
    ]);
  });

  for (const width of [80, 120]) {
    it(`shows user messages, tasks, steers and off-branch events at ${width} columns`, () => {
      expect(open(30).text(width)).toMatchSnapshot();
    });
  }

  it("shows who sent a task or a steer: the parent agent (left out for main), or an unknown sender", () => {
    const v = open(60);
    expect(v.text()).toContain("Steer for subagent:aaa1: stop after one finding");
    expect(v.text()).toMatch(/Steer for subagent:aaa1: stop after one finding\s+unknown sender/);
    expect(v.text()).toMatch(/Message: Please add a lock to the manifest\s+User/);
    expect(v.text()).not.toMatch(/Task for subagent:aaa1.*main/);
  });

  it("opens a long message to its full text, with the time and the sender", () => {
    const v = open(60);
    goTo(v, "Message: actually try jsdiff");
    v.press(KEYS.enter);
    const text = v.text();
    expect(text).toContain("and keep the old output");
    expect(text).toContain("09:20 · User");
  });

  it("shows the text of an open message once: the title is only its head, the body has the text", () => {
    const v = open(60);
    goTo(v, "Message: actually try jsdiff");
    v.press(KEYS.enter);
    const rows = v.text(100).split("\n").map((l) => l.replace(/^│[ ▌]*/, "").replace(/ *│$/, ""));
    expect(rows.filter((l) => l.includes("actually try jsdiff"))).toHaveLength(1);
    expect(rows.filter((l) => l.includes("keep the old output"))).toHaveLength(1);
    expect(v.selected()).toContain("✎ Message");
    // A short message has no body: its full title is the text, once.
    v.press(KEYS.escape);
    expect(v.text(100).split("\n").filter((l) => l.includes("Please add a lock"))).toHaveLength(1);
  });

  it("lists a missing session file only when telemetry is on, and its events show as usual", () => {
    const v = open(60);
    expect(v.text()).toContain("From a session that is gone");
    expect(v.text()).not.toContain("Session file missing");
    v.press("t");
    expect(v.text()).toContain("Session file missing: subagent:gh01");
    expect(status(v)).toBe("Telemetry on · 1 session file missing");
  });
});

describe("prompted by", () => {
  it("every open entry shows the human message before it, and Enter goes to that message", () => {
    const v = open(60);
    goTo(v, "Decision: Use a lock file");
    v.press(KEYS.enter, KEYS.down);
    expect(v.selected()).toContain('→ prompted by User: "Please add a lock to the manifest"');
    expect(footer(v)).toBe("↑↓ move · Enter go to message · p parent");
    v.press(KEYS.enter);
    expect(v.selected()).toContain("Message: Please add a lock to the manifest");
    v.press(KEYS.left);
    expect(v.selected()).toContain('→ prompted by User: "Please add a lock to the manifest"');
  });

  it("is the nearest message: a later event shows the later message", () => {
    const v = open(60);
    goTo(v, "Note: jsdiff it is");
    v.press(KEYS.enter);
    expect(v.text()).toContain('→ prompted by User: "actually try jsdiff and keep the old output"');
  });

  it("is not shown for a child's delegated task, for an event whose message is on an abandoned branch, or when the file is missing", () => {
    const v = open(60);
    goTo(v, "Finding: Race in manifest create");
    v.press(KEYS.enter);
    expect(v.text()).not.toContain("prompted by");
    goTo(v, "Deviation: Pi's helpers");
    v.press(KEYS.enter);
    expect(v.text()).not.toContain("prompted by");
    goTo(v, "From a session that is gone");
    v.press(KEYS.enter);
    expect(v.text()).not.toContain("prompted by");
  });

  it("clears a filter that hides the message and says so", () => {
    const v = open(60);
    goTo(v, "Decision: Use a lock file");
    v.press(KEYS.enter, KEYS.down);
    v.press("/", ..."lock file", KEYS.enter);
    expect(v.text()).toContain("Filter: search");
    v.press(KEYS.down);
    expect(v.selected()).toContain("prompted by");
    v.press(KEYS.enter);
    expect(status(v)).toBe("Filter cleared");
    expect(v.selected()).toContain("Message: Please add a lock");
  });

  it("is shown in the Records tab too, and Enter goes to the Timeline with the message selected", () => {
    appendFileSync(`${w.storage}/root-1/events.jsonl`, `${JSON.stringify(ev("deviation", { ...at("09:26"), title: "Used a different approach", entry: "a6" }))}\n`);
    const v = open(60);
    v.press("6");
    goTo(v, "Used a different approach");
    v.press(KEYS.enter, KEYS.down);
    expect(v.selected()).toContain('→ prompted by User: "actually try jsdiff and keep the old output"');
    v.press(KEYS.enter);
    expect(v.text()).toContain("[Timeline]");
    expect(v.selected()).toContain("✎ Message");
    expect(v.text()).toContain("actually try jsdiff");
    v.press(KEYS.left);
    expect(v.text()).toContain("[Records");
  });
});

describe("off-branch", () => {
  it("dims an event written on a branch that /tree left, with an off-branch badge, and keeps it in the state", () => {
    const v = open(60);
    const line = v.text().split("\n").find((l) => l.includes("Deviation: Pi's helpers"))!;
    expect(line).toMatch(/off-branch\s*│$/);
    expect(v.text().split("\n").filter((l) => l.includes("off-branch"))).toHaveLength(1);
    // The deviation still counts in the derived state: it is with the active records.
    v.press("6");
    expect(v.text()).toContain("Filter: state active");
    expect(v.text()).toContain("Deviation: Pi's helpers");
  });

  it("dims the title and the icon", () => {
    const v = makeViewer(w.storage, { view: "binder", rootId: "root-1" }, { rows: 60, palette: { fg: (c, t) => `<${c}>${t}</${c}>`, bg: (_c, t) => t, bold: (t) => t } });
    // The title and icon are dim; the other entries are not.
    expect(v.text(100)).toContain("<dim>⇄</dim> <dim>Deviation: Pi's helpers");
    expect(v.text(100)).toContain("<accent>◈</accent> Decision: Use a lock file");
  });

  it("puts the badge in the meta line of an open entry", () => {
    const v = open(60);
    goTo(v, "Deviation: Pi's helpers");
    v.press(KEYS.enter);
    expect(v.text(100)).toMatch(/09:12 · off-branch/);
  });
});

describe("telemetry", () => {
  const rowsOf = (v: ReturnType<typeof makeViewer>, width = 100): string[] => v.text(width).split("\n").map((l) => l.replace(/^│[ ▌]*/, "").replace(/ *│$/, ""));

  it("is off by default; t shows tool calls and assistant messages under the message or event before them, t again hides them", () => {
    const v = open(60);
    expect(v.text()).not.toContain("npm i diff");
    v.press("t");
    expect(status(v)).toContain("Telemetry on");
    const rows = rowsOf(v);
    // The user message comes after the decision, so its reply is under the message and not above it.
    const at = rows.findIndex((l) => l.includes("Message: actually try jsdiff"));
    expect(rows.slice(at + 1, at + 3)).toEqual(["◇ assistant: jsdiff it is", "▫ bash npm i diff"].map((s) => expect.stringContaining(s)));
    const decision = rows.findIndex((l) => l.includes("Decision: Use a lock file"));
    expect(rows.slice(decision + 1, at).join("\n")).not.toContain("jsdiff it is");
    expect(rows.findIndex((l) => l.includes("npm i diff"))).toBeGreaterThan(at);
    expect(v.text()).not.toContain("binder_add_records");
    v.press("t");
    expect(status(v)).toBe("Telemetry off");
    expect(v.text()).not.toContain("npm i diff");
  });

  it("groups a child's telemetry under a header for that child", () => {
    const v = open(80);
    v.press("t");
    const rows = rowsOf(v);
    const note = rows.findIndex((l) => l.includes("Note: jsdiff it is"));
    expect(rows.slice(note + 1, note + 6)).toEqual([
      expect.stringContaining("subagent also check the tests"),
      expect.stringContaining("Task for subagent:aaa1"),
      expect.stringContaining("┄ subagent:aaa1"),
      expect.stringContaining("reading the diff"),
      expect.stringContaining("read src/store.ts"),
    ]);
    // A steer message of the child has its own reply under it.
    const steer = rows.findIndex((l) => l.includes("Steer for subagent:aaa1: also check the tests"));
    expect(rows.slice(steer + 1, steer + 4)).toEqual([expect.stringContaining("┄ subagent:aaa1"), expect.stringContaining("checking the tests"), expect.stringContaining("bash npm test")]);
  });

  it("the footer offers t on an entry and says what it does", () => {
    const v = open(60);
    goTo(v, "Decision: Use a lock file");
    expect(footer(v)).toContain("e editor · t telemetry · l binders");
    v.press("t");
    expect(footer(v)).toContain("t hide telemetry");
  });

  for (const width of [80, 120]) {
    it(`shows telemetry, with a child group, at ${width} columns`, () => {
      const v = open(36);
      v.press("t");
      expect(v.text(width)).toMatchSnapshot();
    });
  }

  it("searches and filters include telemetry and user messages", () => {
    const v = open(60);
    v.press("t", "/", ..."npm i diff", KEYS.enter);
    expect(v.text()).toContain("Filter: search");
    expect(v.text()).toContain("Message: actually try jsdiff");
    expect(v.text()).not.toContain("Note: jsdiff it is");
  });
});

describe("cites a message or tool call of a session", () => {
  it("shows the cited item, Enter turns telemetry on and selects it, and ← goes back", () => {
    const v = open(60);
    goTo(v, "Note: jsdiff it is");
    v.press(KEYS.enter);
    goTo(v, "cites assistant message: jsdiff it is");
    expect(footer(v)).toContain("Enter go to telemetry");
    v.press(KEYS.enter);
    expect(status(v)).toBe("Telemetry on");
    expect(v.selected()).toContain("assistant: jsdiff it is");
    v.press(KEYS.left);
    expect(v.selected()).toContain("cites assistant message: jsdiff it is");
  });

  it("a user message of the session is a link to that message in the Timeline", () => {
    writeBinder(w.storage, "root-1", [...w.events, ev("note", { ...at("09:30"), title: "Cites the ask", entry: "a6", cites: ["session:root-1#u1"] })], { root_session_file: w.root.file });
    const v = open(60);
    goTo(v, "Note: Cites the ask");
    v.press(KEYS.enter);
    goTo(v, "cites message: Please add a lock to the manifest");
    v.press(KEYS.enter);
    expect(v.selected()).toContain("Message: Please add a lock to the manifest");
  });

  it("is dim with (missing) for a session file that is gone, and Enter shows an error", () => {
    const v = open(60);
    goTo(v, "Note: jsdiff it is");
    v.press(KEYS.enter);
    goTo(v, "(missing)");
    expect(v.selected()).toContain("cites session ghost-gh#zz (missing)");
    v.press(KEYS.enter);
    expect(status(v)).toBe("The session file is missing.");
    expect(v.text()).not.toContain("npm i diff");
  });

  it("an entry that is not in the file is not found", () => {
    const v = open(60);
    goTo(v, "Note: jsdiff it is");
    v.press(KEYS.enter);
    goTo(v, "(not found)");
    v.press(KEYS.enter);
    expect(status(v)).toBe("That message or tool call is not shown in telemetry.");
  });

  it("an entry on a branch that /tree left is not found, though it is in the file", () => {
    // a3 is an assistant message of the abandoned branch: telemetry does not show it.
    writeBinder(w.storage, "root-1", [...w.events, ev("note", { ...at("09:30"), title: "Cites the old branch", entry: "a6", cites: ["session:root-1#a3"] })], { root_session_file: w.root.file });
    const v = open(60);
    goTo(v, "Note: Cites the old branch");
    v.press(KEYS.enter);
    goTo(v, "(not found)");
    expect(v.selected()).toContain("cites session root-1#a3 (not found)");
    v.press(KEYS.enter);
    expect(status(v)).toBe("That message or tool call is not shown in telemetry.");
  });

  it("the dim link is styled dim", () => {
    const v = makeViewer(w.storage, { view: "binder", rootId: "root-1" }, { rows: 60, palette: { fg: (c, t) => `<${c}>${t}</${c}>`, bg: (_c, t) => t, bold: (t) => t } });
    goTo(v, "Note: jsdiff it is");
    v.press(KEYS.enter);
    expect(v.text(120)).toContain("<dim>cites session ghost-gh#zz (missing)</dim>");
  });
});

describe("filters and live changes", () => {
  it("the author filter has human for the user's messages", () => {
    const v = open(60);
    v.press("f", "a");
    // any → human is first in the order of the kinds that are present.
    expect(v.text()).toContain("author human");
    expect(v.text()).toContain("Message: Please add a lock to the manifest");
    expect(v.text()).not.toContain("Task for subagent:aaa1");
    expect(v.text()).not.toContain("Decision: Use a lock file");
  });

  it("the type filter has message, task and steer", () => {
    const v = open(60);
    v.press("f", "t");
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const m = /type (\S+)/.exec(v.text());
      if (m) seen.add(m[1]!);
      v.press("t");
    }
    expect([...seen]).toEqual(expect.arrayContaining(["message", "task", "steer"]));
  });

  it("a message that arrives while the overlay is open shows after the next refresh", () => {
    const v = open(60);
    expect(v.text()).not.toContain("one more thing");
    appendFileSync(w.root.file, jsonl([userEntry("u9", "a7", "11:30", "one more thing"), assistantEntry("a9", "u9", "11:31", "ok")]));
    expect(v.viewer.poll()).toBe(true);
    expect(v.text()).toContain("Message: one more thing");
    expect(v.viewer.poll()).toBe(false);
  });

  it("a child that starts while the overlay is open shows after the next refresh", () => {
    const v = open(60);
    expect(v.viewer.poll()).toBe(false);
    writeChild({ id: "root-1", file: w.root.file }, "child-ccc3", { runId: "run-new", entries: [userEntry("n1", null, "11:40", "A brand new task")] });
    expect(v.viewer.poll()).toBe(true);
    expect(v.text()).toContain("Task for subagent:ccc3: A brand new task");
    expect(v.viewer.poll()).toBe(false);
  });
});
