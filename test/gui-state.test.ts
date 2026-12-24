import { beforeEach, describe, expect, it } from "vitest";
import type { BinderAnswer, Failed, Methods } from "../gui/api.ts";
import type { Item } from "../gui/rows.ts";
import { SessionPanel } from "../gui/state.ts";
import type { TextField } from "../gui/state.ts";

/** The desktop panel without the app: a server, a dialog and text fields that the test controls. */

class Field implements TextField {
  text: string;
  selection = [0, 0];
  constructor(text: string) {
    this.text = text;
  }
  Text() {
    return this.text;
  }
  SetText(text: string) {
    this.text = text;
  }
  Focus() {}
  SetSelectionUtf16(anchor: number, focus: number) {
    this.selection = [anchor, focus];
    return true;
  }
}

type Answers = { [M in keyof Methods]?: (input: Methods[M]["input"]) => Methods[M]["output"] | Failed | Promise<Methods[M]["output"] | Failed> };

let server: Answers;
let calls: [string, unknown][];
let draws: number;
let asked: string[];
let answers: (boolean | (() => boolean))[];
let panel: SessionPanel<Field>;

beforeEach(() => {
  server = {};
  calls = [];
  draws = 0;
  asked = [];
  answers = [];
  panel = new SessionPanel<Field>(
    "ses_1",
    {
      call: async (method, input) => {
        calls.push([method, input]);
        return (await (server[method] as (input: unknown) => never)(input)) as never;
      },
      changed: () => void draws++,
      confirm: async ({ body }) => {
        asked.push(body);
        const next = answers.shift() ?? false;
        return typeof next === "function" ? next() : next;
      },
      newField: (text) => new Field(text),
    },
    new Field(""),
  );
});

const item = (key: string, more: Partial<Item> = {}): Item => ({ key, ref: `event:${key}`, kind: "entry", title: [{ text: key }], ...more });
const binder = (more: Partial<BinderAnswer> = {}, tabs: Partial<BinderAnswer["tabs"]> = {}): BinderAnswer => ({
  rootId: "ses_1",
  own: true,
  title: "Plan",
  stamp: "1",
  tab: "timeline",
  counts: {},
  hasPlan: true,
  tabs: { timeline: [], plan: [], steps: [], findings: [], records: [], artifacts: [], ...tabs },
  ...more,
});
const keys = () => panel.rows().map((r) => r.key);
/** An answer that comes when the test says so. */
function later<T>() {
  let come!: (value: T) => void;
  const answer = new Promise<T>((resolve) => (come = resolve));
  return { answer, come };
}

describe("reading", () => {
  it("draws only when something changed, and asks with the last stamp", async () => {
    server.binder = () => binder();
    await panel.refresh();
    expect([panel.status, draws]).toEqual(["ready", 1]);
    server.binder = () => ({ same: true });
    await panel.refresh();
    expect(draws).toBe(1);
    expect(calls.at(-1)).toEqual(["binder", { sessionID: "ses_1", rootId: "ses_1", stamp: "1" }]);
  });

  it("asks once at a time", async () => {
    const slow = later<BinderAnswer>();
    server.binder = () => slow.answer;
    const both = [panel.refresh(), panel.refresh()];
    slow.come(binder());
    await Promise.all(both);
    expect(calls).toHaveLength(1);
  });

  it("keeps what it has when the server is away, says so once, and recovers", async () => {
    server.binder = () => binder({}, { timeline: [item("a")] });
    await panel.refresh();
    server.binder = () => ({ error: "away" });
    await panel.refresh();
    await panel.refresh();
    expect([panel.problem, keys(), draws]).toEqual(["away", ["a"], 2]);
    server.binder = () => ({ same: true });
    await panel.refresh();
    expect([panel.problem, draws]).toEqual([undefined, 3]);
  });

  it("shows the binder when the session gets one", async () => {
    server.binder = () => ({ missing: true });
    await panel.refresh();
    await panel.refresh();
    expect([panel.status, draws]).toEqual(["missing", 1]);
    server.binder = () => binder();
    await panel.refresh();
    expect(panel.status).toBe("ready");
  });

  it("drops an answer for a place that was left", async () => {
    const slow = later<BinderAnswer>();
    server.binder = ({ rootId }) => (rootId === "ses_2" ? slow.answer : binder());
    server.list = () => ({ items: [item("ses_2")] });
    const other = panel.showBinder("ses_2");
    await panel.showList();
    slow.come(binder({ rootId: "ses_2", title: "Late" }));
    await other;
    expect([panel.view, panel.binder, keys()]).toEqual(["list", undefined, ["ses_2"]]);
    await panel.showOwn();
    expect([panel.binder?.title, panel.away]).toEqual(["Plan", false]);
  });

  it("searches the list on the server, with the newest text", async () => {
    const slow = later<{ items: Item[] }>();
    server.list = ({ query }) => (query === "" ? { items: [item("all")] } : query === "a" ? slow.answer : { items: [item(query)] });
    await panel.showList();
    panel.setQuery("a");
    panel.setQuery("ab");
    slow.come({ items: [item("a")] });
    await new Promise((r) => setTimeout(r));
    expect(keys()).toEqual(["ab"]);
  });
});

describe("the place of the reader", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => item(`r${i}`, { body: "x" }));
  const show = async (n: number, stamp: string) => {
    server.binder = () => binder({ stamp }, { timeline: rows(n), findings: rows(30) });
    await panel.refresh();
  };

  it("is the newest entry of the Timeline, and follows it while it is on screen", async () => {
    await show(50, "1");
    expect(panel.scrollTo).toBe(49);
    panel.seen(panel.place, 0, 20); // where the list starts
    expect(panel.scrollTo).toBe(49);
    panel.seen(panel.place, 30, 50);
    expect(panel.scrollTo).toBeUndefined();
    await show(51, "2");
    expect(panel.scrollTo).toBe(50);
    panel.seen(panel.place, 31, 51);
    panel.seen(panel.place, 10, 30);
    await show(52, "3");
    expect(panel.scrollTo).toBeUndefined();
  });

  it("is the top of the list of binders", async () => {
    server.list = () => ({ items: rows(50) });
    await panel.showList();
    expect(panel.scrollTo).toBeUndefined();
  });

  it("is known again when a wanted row never came on screen", async () => {
    await show(50, "1");
    panel.seen(panel.place, 0, 20);
    panel.seen(panel.place, 5, 25);
    await show(51, "2");
    panel.enter();
    expect(panel.scrollTo).toBe(24);
  });

  it("is kept at the top of the Timeline, and under the plan editor", async () => {
    await show(50, "1");
    panel.seen(panel.place, 30, 50);
    panel.seen(panel.place, 0, 20);
    panel.showTab("plan");
    server.binder = () => binder({ stamp: "2" }, { timeline: rows(50), plan: rows(50) });
    server.plan = () => ({ text: "x", revision: 1 });
    await panel.refresh();
    panel.seen(panel.place, 10, 30);
    await panel.edit();
    await panel.cancel();
    expect(panel.scrollTo).toBe(29);
    panel.showTab("timeline");
    expect(panel.scrollTo).toBe(19);
  });

  it("is kept in each tab, with the open rows; a tab starts without the search of the last one", async () => {
    await show(50, "1");
    panel.seen(panel.place, 30, 50);
    panel.seen(panel.place, 10, 30);
    panel.toggle("r12");
    panel.showTab("findings");
    expect(panel.scrollTo).toBeUndefined();
    panel.searchField.SetText("r2");
    panel.setQuery("r2");
    expect(keys()).toContain("r29");
    expect(keys()).not.toContain("r1");
    panel.showTab("timeline");
    expect([panel.scrollTo, panel.searchField.text, panel.rows()[12]!.open]).toEqual([29, "", true]);
  });

  it("goes to the target of a link, and opens it", async () => {
    server.binder = () => binder({}, { timeline: [item("a"), item("b")], findings: [item("f", { body: "x" })] });
    await panel.refresh();
    panel.follow({ type: "event", id: "f" });
    expect([panel.tab, panel.scrollTo, panel.rows()[0]!.open, panel.marked]).toEqual(["findings", 0, true, "f"]);
    panel.toggle("f");
    expect(panel.marked).toBeUndefined(); // the user did something else
    panel.toggle("f");
    panel.follow({ type: "event", id: "b" });
    expect(panel.tab).toBe("timeline");
    panel.follow({ type: "event", id: "f" });
    expect(panel.rows()[0]!.open).toBe(true); // it was open: not closed
    panel.follow({ type: "event", id: "none" });
    expect(panel.note).toBe("That item was not found.");
  });

  it("reads the start of an artifact once, again after a failure, and again in a binder that is opened again", async () => {
    const previews = () => calls.filter(([m]) => m === "preview");
    const settled = () => new Promise((r) => setTimeout(r));
    server.binder = () => binder({}, { artifacts: [item("x", { artifact: { event: "e", index: 1 } })] });
    server.list = () => ({ items: [] });
    server.preview = () => ({ error: "away" });
    await panel.refresh();
    panel.showTab("artifacts");
    for (let i = 0; i < 3; i++) panel.toggle("x");
    await settled();
    expect([previews(), panel.previews.get("x")]).toEqual([[["preview", { rootId: "ses_1", event: "e", index: 1 }]], ["away"]]);
    server.preview = () => ({ lines: ["one"] });
    panel.toggle("x");
    panel.toggle("x");
    await settled();
    panel.toggle("x");
    panel.toggle("x");
    expect([previews().length, panel.previews.get("x")]).toEqual([2, ["one"]]);
    await panel.showList();
    await panel.showOwn();
    await settled();
    expect([previews().length, panel.previews.get("x")]).toEqual([3, ["one"]]);
  });

  it("is the own binder also when it was opened from the list", async () => {
    server.binder = () => binder();
    await panel.showBinder("ses_1");
    expect(panel.away).toBe(false);
  });
});

describe("editing the plan", () => {
  const saves = () => calls.filter(([m]) => m === "savePlan").map(([, input]) => (input as { from: number }).from);
  const start = async () => {
    server.binder = () => binder({ tab: "plan" });
    server.plan = () => ({ text: "one\ntwo\n", revision: 3 });
    await panel.refresh();
    await panel.edit();
    return panel.draft!;
  };

  it("is offered on the Plan and Steps tabs of the session's own binder", async () => {
    server.binder = ({ rootId }) => binder(rootId === "ses_2" ? { rootId, own: false, tab: "plan" } : {});
    await panel.refresh();
    expect(panel.canEdit).toBe(false);
    panel.showTab("steps");
    expect(panel.canEdit).toBe(true);
    await panel.showBinder("ses_2");
    expect(panel.canEdit).toBe(false);
  });

  it("saves with the revision it started from, and shows the new plan", async () => {
    const draft = await start();
    draft.field.text = "one\nthree\n";
    server.savePlan = () => ({ status: "saved", revision: 4, note: "Saved as revision 4." });
    server.binder = () => binder({ tab: "plan", stamp: "2", title: "New" });
    await panel.save();
    expect(calls.find(([m]) => m === "savePlan")![1]).toEqual({ sessionID: "ses_1", text: "one\nthree\n", from: 3 });
    expect([panel.draft, panel.note, panel.binder?.title]).toEqual([undefined, "Saved as revision 4. The agent is told at its next step.", "New"]);
  });

  it("sends nothing without a change", async () => {
    const draft = await start();
    draft.field.text = "one\ntwo\n\n";
    await panel.save();
    expect([panel.draft, saves(), panel.note]).toEqual([undefined, [], "No changes."]);
  });

  it("is not touched by a refresh, other tabs and other binders", async () => {
    const draft = await start();
    draft.field.text = "mine";
    server.binder = ({ rootId }) => binder({ stamp: "9", tab: "plan", rootId: rootId ?? "ses_1", own: rootId !== "ses_2" });
    await panel.refresh();
    expect(panel.editing).toBe(true);
    panel.showTab("records");
    expect(panel.editing).toBe(false);
    await panel.showBinder("ses_2");
    expect(panel.editing).toBe(false);
    await panel.showOwn();
    panel.showTab("plan");
    await panel.edit(); // does not start over
    expect([panel.editing, panel.draft!.field.text]).toEqual([true, "mine"]);
  });

  it("shows the line of a problem and keeps the draft", async () => {
    const draft = await start();
    draft.field.text = "one\nbroken\nthree";
    server.savePlan = () => ({ status: "invalid", error: "line 2: no title" });
    await panel.save();
    expect([draft.problem, draft.field.selection, draft.saving, panel.draft]).toEqual(["Not saved: line 2: no title.", [4, 10], false, draft]);
    server.savePlan = () => ({ error: "away" });
    await panel.save();
    expect([draft.problem, draft.field.text]).toEqual(["Not saved: away", "one\nbroken\nthree"]);
    server.savePlan = () => {
      throw new Error("broke");
    };
    await panel.save();
    expect([draft.problem, draft.saving]).toEqual(["Not saved: broke", false]);
  });

  it("asks before it replaces a newer plan, again when one more came in; no keeps the draft", async () => {
    const draft = await start();
    draft.field.text = "mine";
    let newest = 5;
    server.savePlan = ({ from }) => (from === newest ? { status: "saved", revision: newest + 1, note: "Saved." } : { status: "conflict", revision: newest, question: `Replace ${newest}?` });
    answers = [false];
    await panel.save();
    expect([draft.problem, draft.field.text, draft.from]).toEqual(["Not saved: the plan changed while you edited. Your draft is kept.", "mine", 3]);
    answers = [() => ((newest = 6), true), true];
    await panel.save();
    expect([asked, saves(), panel.draft]).toEqual([["Replace 5?", "Replace 5?", "Replace 6?"], [3, 3, 5, 6], undefined]);
  });

  it("is discarded at once when unchanged, else after a question", async () => {
    await start();
    await panel.cancel();
    expect([panel.draft, asked]).toEqual([undefined, []]);
    const draft = await start();
    draft.field.text = "mine";
    await panel.cancel();
    expect(panel.draft).toBe(draft);
    answers = [true];
    await panel.cancel();
    expect(panel.draft).toBeUndefined();
  });

  it("saves once, and can't be cancelled meanwhile", async () => {
    const draft = await start();
    draft.field.text = "mine";
    const slow = later<Methods["savePlan"]["output"]>();
    server.savePlan = () => slow.answer;
    const first = panel.save();
    await panel.save();
    await panel.cancel();
    expect([saves(), asked, panel.draft]).toEqual([[3], [], draft]);
    slow.come({ status: "unchanged", revision: 3 });
    await first;
    expect(panel.note).toBe("No changes: the plan already has this text.");
  });
});
