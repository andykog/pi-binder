import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import piBinder from "../src/index.ts";
import { listBinders, matchBinders } from "../src/view/model.ts";
import { chooseStart, runBinderCommand } from "../src/tui/command.ts";
import { BinderViewer } from "../src/tui/viewer.ts";
import { makeTempDir } from "./helpers.ts";
import { makeRig, planDoc } from "./tools-helpers.ts";
import type { Rig } from "./tools-helpers.ts";
import { derive } from "../src/derive.ts";
import { readEvents } from "../src/store.ts";
import { ev, plain, sampleEvents, writeBinder } from "./tui-helpers.ts";

describe("binder list data", () => {
  let dir: string;
  beforeEach(() => {
    dir = makeTempDir();
    writeBinder(dir, "root-1", sampleEvents());
    writeBinder(dir, "root-2", [ev("meta", { key: "branch", value: "main" }), ev("finding", { title: "A" })], { repo_name: "other", started_at: "2025-12-10T09:00:00.000Z" });
    writeBinder(dir, "root-3", [ev("plan", { markdown: "# Fix flaky test", steps: [], reset: [] })], { repo_name: "third", started_at: "2025-12-20T09:00:00.000Z" });
  });

  it("lists the current binder first, then newest first, with the facts the columns show", () => {
    const list = listBinders(dir, "root-2");
    expect(list.map((b) => b.rootId)).toEqual(["root-2", "root-3", "root-1"]);
    expect(list.find((b) => b.rootId === "root-1")).toMatchObject({ repo: "pi-binder", branch: "feat/binder-store", prNumber: 7, title: "pi-binder extension", openFindings: 1 });
    expect(list.find((b) => b.rootId === "root-2")).toMatchObject({ branch: "main", title: undefined, openFindings: 1 });
    expect(listBinders(dir).map((b) => b.rootId)).toEqual(["root-3", "root-1", "root-2"]);
  });

  it("has the facts of the STATUS column: plan, steps, open findings, failed checks, records", () => {
    const list = listBinders(dir);
    const status = (id: string) => {
      const b = list.find((x) => x.rootId === id)!;
      return { hasPlan: b.hasPlan, steps: `${b.stepsState} ${b.stepsDone}/${b.stepsTotal}`, open: b.openFindings, failed: b.failedChecks, records: b.records };
    };
    expect(status("root-1")).toEqual({ hasPlan: true, steps: "in_progress 1/4", open: 1, failed: 1, records: 3 });
    expect(status("root-2")).toEqual({ hasPlan: false, steps: "undefined 0/0", open: 1, failed: 0, records: 0 });
    expect(status("root-3")).toEqual({ hasPlan: true, steps: "undefined 0/0", open: 0, failed: 0, records: 0 }); // a plan without steps
  });

  it("sums up the steps: blocked wins, then all done or cancelled, then any started, else pending", () => {
    const plan = ev("plan", { markdown: "# P", steps: [{ n: 1, title: "A" }, { n: 2, title: "B" }], reset: [] });
    const state = (...updates: [number, string][]) => {
      writeBinder(dir, "steps", [plan, ...updates.map(([step, action]) => ev("update", { step, action }))]);
      return listBinders(dir).find((b) => b.rootId === "steps")!.stepsState;
    };
    expect(state()).toBe("pending");
    expect(state([1, "resolve"])).toBe("in_progress"); // between steps: started, nothing running
    expect(state([1, "resolve"], [2, "block"])).toBe("blocked");
    expect(state([1, "resolve"], [2, "cancel"])).toBe("done");
  });

  it("is cached by the modification time of events.jsonl", () => {
    const first = listBinders(dir);
    expect(listBinders(dir)[0]).toBe(first[0]); // nothing read again
    const file = join(dir, "root-3", "events.jsonl");
    appendFileSync(file, `${JSON.stringify(ev("finding", { title: "New", ts: "2025-12-21T09:00:00.000Z" }))}\n`);
    const later = new Date(Date.now() + 5000);
    utimesSync(file, later, later);
    const again = listBinders(dir);
    expect(again.find((b) => b.rootId === "root-3")!.openFindings).toBe(1);
    expect(again.find((b) => b.rootId === "root-1")).toBe(first.find((b) => b.rootId === "root-1"));
  });

  it("skips folders without a manifest or events, and a missing storage dir is an empty list", () => {
    mkdirSync(join(dir, "stray"));
    writeFileSync(join(dir, "notes.txt"), "not a binder");
    expect(listBinders(dir).map((b) => b.rootId).sort()).toEqual(["root-1", "root-2", "root-3"]);
    expect(listBinders(join(dir, "nope"))).toEqual([]);
  });

  it("searches repo, branch, PR, title and ids; every word must match", () => {
    const list = listBinders(dir);
    const ids = (q: string) => matchBinders(list, q).map((b) => b.rootId);
    expect(ids("")).toHaveLength(3);
    expect(ids("OTHER")).toEqual(["root-2"]);
    expect(ids("feat/binder")).toEqual(["root-1"]);
    expect(ids("#7")).toEqual(["root-1"]);
    expect(ids("pr 7")).toEqual(["root-1"]);
    expect(ids("flaky test")).toEqual(["root-3"]);
    expect(ids("flaky other")).toEqual([]);
    expect(ids("root-2")).toEqual(["root-2"]);
  });

  it("matches ids only by their start, so UUID-like ids do not match every digit or letter", () => {
    const uuid = (n: number) => `${n}7b1c2d3-7e4a-4f70-8a97-17c9d0e5f6a${n}`;
    for (const n of [1, 2, 3, 4]) writeBinder(dir, uuid(n), [ev("meta", { key: "branch", value: `topic-${n}` }), ev("note", { title: "x", session: `ab7a7a7${n}-aaaa-4bbb-8ccc-dddddddddddd` })], { repo_name: `repo${n}` });
    writeBinder(dir, "9e0f1a2b-0000-4000-8000-000000000000", [ev("meta", { key: "pr", value: "https://github.com/ak/other/pull/7", number: 7 })], { repo_name: "seven" });
    const list = listBinders(dir);
    const ids = (q: string) => matchBinders(list, q).map((b) => b.rootId).sort();
    // "7" is in every UUID above, and in root-1's PR number: only the PR matches
    expect(ids("7")).toEqual(["9e0f1a2b-0000-4000-8000-000000000000", "root-1"]);
    expect(ids("#7")).toEqual(["9e0f1a2b-0000-4000-8000-000000000000", "root-1"]);
    expect(ids("d3")).toEqual([]); // inside the ids, not at the start
    expect(ids("9e0f")).toEqual(["9e0f1a2b-0000-4000-8000-000000000000"]); // the start of a root id
    expect(ids("ab7a7a73")).toEqual([uuid(3)]); // the start of a session id that wrote to the binder
    expect(ids("ab7a7a7")).toHaveLength(4);
    expect(ids("DDDD")).toEqual([]); // not the start
  });

  describe("what /binder opens", () => {
    it("opens the current binder, or the list with a line that says there is none", () => {
      expect(chooseStart("", dir, "root-1")).toEqual({ view: "binder", rootId: "root-1" });
      expect(chooseStart("  ", dir, undefined)).toEqual({ view: "list", notice: "This session has no binder yet." });
    });

    it("opens a binder that is the only match, otherwise the filtered list", () => {
      expect(chooseStart("other", dir, "root-1")).toEqual({ view: "binder", rootId: "root-2" });
      expect(chooseStart("root-3", dir, undefined)).toEqual({ view: "binder", rootId: "root-3" });
      expect(chooseStart("7", dir, undefined)).toEqual({ view: "binder", rootId: "root-1" });
      expect(chooseStart("fix", dir, undefined)).toEqual({ view: "binder", rootId: "root-3" });
      expect(chooseStart("nothing", dir, undefined)).toEqual({ view: "list", query: "nothing" });
      expect(chooseStart("root", dir, undefined)).toEqual({ view: "list", query: "root" }); // several ids start with it
    });

    it("finds a binder by the id of any session that wrote to it", () => {
      writeBinder(dir, "root-4", [ev("note", { title: "x", session: "child-abc" })], { repo_name: "four" });
      expect(chooseStart("child-abc", dir, undefined)).toEqual({ view: "binder", rootId: "root-4" });
    });
  });
});

describe("/binder", () => {
  let rig: Rig;
  let written: string[];
  beforeEach(() => {
    rig = makeRig();
    written = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string) => (written.push(String(chunk)), true)) as never);
  });
  afterEach(() => vi.restoreAllMocks());

  const ctx = (mode: "tui" | "print" | "json" | "rpc", extra: object = {}) => ({ ...rig.host(), mode, hasUI: mode === "tui" || mode === "rpc", ...extra });

  const register = () => {
    const commands: Record<string, any> = {};
    const shortcuts: Record<string, any> = {};
    piBinder(
      {
        registerTool: () => {},
        registerCommand: (name: string, options: any) => (commands[name] = options),
        registerShortcut: (key: string, options: any) => (shortcuts[key] = options),
        on: () => {},
        getActiveTools: () => [],
        setActiveTools: () => {},
      } as never,
      rig.env,
    );
    return { commands, shortcuts };
  };

  it("is registered by the extension, with the configured shortcut (ctrl+alt+b by default)", async () => {
    const { commands, shortcuts } = register();
    expect(commands.binder.description).toContain("/binder");
    expect(Object.keys(shortcuts)).toEqual(["ctrl+alt+b"]);

    await shortcuts["ctrl+alt+b"].handler(ctx("print"));
    expect(written.join("")).toBe("This session has no binder yet.\n");

    rig.config.value = { config: { ...rig.config.value.config, shortcut: "ctrl+b" } };
    expect(Object.keys(register().shortcuts)).toEqual(["ctrl+b"]);
    rig.config.value = { config: { ...rig.config.value.config, shortcut: false } };
    expect(register().shortcuts).toEqual({});
  });

  it("prints binder_status without a UI, and says so when there is no binder", async () => {
    await runBinderCommand(rig.env, "", ctx("print") as never);
    expect(written.join("")).toBe("This session has no binder yet.\n");

    await rig.call("binder_write_plan", { markdown: planDoc("", [{ n: 1, title: "A" }]) });
    written.length = 0;
    await runBinderCommand(rig.env, "", ctx("print") as never);
    expect(written.join("")).toContain("1 A");
    expect(written.join("")).toContain("pending");
  });

  it("keeps stdout for the event stream in JSON mode: the text goes to stderr", async () => {
    const errors: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string) => (errors.push(String(chunk)), true)) as never);
    await runBinderCommand(rig.env, "", ctx("json") as never);
    expect(written).toEqual([]);
    expect(errors.join("")).toBe("This session has no binder yet.\n");
  });

  it("sends the same text as a notification in RPC mode", async () => {
    await rig.call("binder_write_plan", { markdown: planDoc("", [{ n: 1, title: "A" }]) });
    const c = ctx("rpc");
    await runBinderCommand(rig.env, "", c as never);
    expect(c.ui.notify).toHaveBeenCalledWith(expect.stringContaining("1 A"), "info");
    expect(written).toEqual([]);
  });

  it("opens a focused overlay of about 90% in a TUI, on the session's own binder", async () => {
    await rig.call("binder_write_plan", { markdown: planDoc("# The plan\n\nBody.", [{ n: 1, title: "Only step" }]) });
    let factory: any;
    let options: any;
    const custom = vi.fn(async (f: unknown, o: unknown) => {
      factory = f;
      options = o;
    });
    await runBinderCommand(rig.env, "", ctx("tui", { ui: { custom, notify: vi.fn() } }) as never);
    expect(custom).toHaveBeenCalledTimes(1);
    expect(options).toMatchObject({ overlay: true, overlayOptions: { width: "90%", maxHeight: "90%", anchor: "center" } });

    const done = vi.fn();
    const tui = { terminal: { rows: 30 }, requestRender: vi.fn() };
    const viewer: BinderViewer = factory(tui, plain, new KeybindingsManager(TUI_KEYBINDINGS), done);
    expect(viewer).toBeInstanceOf(BinderViewer);
    const lines = viewer.render(100);
    expect(lines).toHaveLength(27); // 90% of 30 rows
    expect(lines.join("\n")).toContain("Plan revision 1 · 1 step");
    viewer.handleInput("\x1b");
    expect(done).toHaveBeenCalled();
  });

  describe("the tab a binder opens on", () => {
    /** `/binder <args>` in a TUI: the viewer, and its tab bar with the current tab in brackets. */
    const open = async (args = "") => {
      let factory: any;
      const custom = vi.fn(async (f: unknown) => void (factory = f));
      await runBinderCommand(rig.env, args, ctx("tui", { ui: { custom, notify: vi.fn() } }) as never);
      const palette = { ...plain, bold: (text: string) => `[${text}]` };
      const viewer: BinderViewer = factory({ terminal: { rows: 30 }, requestRender: vi.fn() }, palette, new KeybindingsManager(TUI_KEYBINDINGS), vi.fn());
      return { viewer, bar: () => viewer.render(100)[1]! };
    };
    const setDefault = (defaultTab: "plan" | "findings") => (rig.config.value = { config: { ...rig.config.value.config, defaultTab } });

    beforeEach(async () => {
      await rig.call("binder_write_plan", { markdown: planDoc("# The plan", [{ n: 1, title: "A" }]) });
      writeBinder(rig.storageDir, "other-root", [ev("note", { title: "x" })], { repo_name: "other" });
    });

    it("is the last one of that binder, also after the viewer closed", async () => {
      const first = await open();
      expect(first.bar()).toContain("[Timeline]");
      first.viewer.handleInput("3");
      first.viewer.handleInput("\x1b");
      expect((await open()).bar()).toContain("[Steps (0/1)]");
      expect((await open("other-root")).bar()).toContain("[Timeline]"); // each binder has its own
    });

    it("is the last one of that binder when it is opened again from the list", async () => {
      const { viewer, bar } = await open("other-root");
      viewer.handleInput("5");
      const openFromList = (query: string) => ["l", "/", ...query, "\r", "\r"].forEach((key) => viewer.handleInput(key));
      openFromList(rig.root.rootId);
      expect(bar()).toContain("[Timeline]");
      openFromList("other-root");
      expect(bar()).toContain("[Records (1)]");
    });

    it("is defaultTab the first time; the last one wins after that", async () => {
      setDefault("plan");
      const { viewer, bar } = await open();
      expect(bar()).toContain("[Plan]");
      expect(viewer.render(100).join("\n")).toContain("The plan");
      viewer.handleInput("1");
      expect((await open()).bar()).toContain("[Timeline]");
      setDefault("findings"); // read on every open
      expect((await open("other-root")).bar()).toContain("[Findings (0)]");
    });
  });

  it("opens the list with a line when the session has no binder", async () => {
    let factory: any;
    const custom = vi.fn(async (f: unknown) => void (factory = f));
    await runBinderCommand(rig.env, "", ctx("tui", { ui: { custom, notify: vi.fn() } }) as never);
    const viewer: BinderViewer = factory({ terminal: { rows: 30 }, requestRender: vi.fn() }, plain, new KeybindingsManager(TUI_KEYBINDINGS), vi.fn());
    expect(viewer.render(100).join("\n")).toContain("This session has no binder yet.");
  });
});


describe("/binder, editing the plan", () => {
  beforeAll(() => initTheme(undefined, false));
  let rig: Rig;
  beforeEach(() => {
    rig = makeRig();
    vi.spyOn(process.stdout, "write").mockImplementation((() => true) as never);
  });
  afterEach(() => vi.restoreAllMocks());

  /** Opens the overlay as Pi does: the factory, the options, and a handle for onHandle. */
  async function openOverlay(pi: object, extra: object = {}) {
    let factory: any;
    let options: any;
    const custom = vi.fn(async (f: unknown, o: unknown) => {
      factory = f;
      options = o;
    });
    const confirm = vi.fn(async () => true);
    const ctx = { ...rig.host(), mode: "tui", hasUI: true, ui: { custom, confirm, notify: vi.fn() }, ...extra };
    await runBinderCommand(rig.env, "", ctx as never, pi as never);
    const handle = { setHidden: vi.fn(), focus: vi.fn() };
    options.onHandle(handle);
    const tui = { terminal: { rows: 40 }, requestRender: vi.fn(), stop: vi.fn(), start: vi.fn() };
    const viewer: BinderViewer = factory(tui, plain, new KeybindingsManager(TUI_KEYBINDINGS), vi.fn());
    return { viewer, handle, confirm, tui, options };
  }

  it("edits with Pi's externalEditor setting, stores the revision and sends the message with display and nextTurn", async () => {
    await rig.call("binder_write_plan", { markdown: planDoc("# Plan\n\nOld.\n", [{ n: 1, title: "Only step" }]) });
    const sendMessage = vi.fn();
    const pi = { sendMessage, getSettings: () => ({ externalEditor: `sh -c 'sed -i.bak "s/Old\\./New./" "$0"'` }) };
    const { viewer, handle } = await openOverlay(pi);
    expect(handle).toBeDefined();
    viewer.handleInput("2");
    viewer.handleInput("e");
    await viewer.settled();
    const d = derive(rig.events());
    expect(d.revisions.map((r) => r.markdown)).toEqual(["# Plan\n\nOld.", "# Plan\n\nNew."]);
    expect(d.revisions[1]!.event.author).toEqual({ kind: "human", name: "User" });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [message, options] = sendMessage.mock.calls[0]!;
    expect(message).toMatchObject({ customType: "binder-plan-edited", display: true });
    expect(message.content).toContain("The user edited the plan.");
    expect(message.content).toContain("Steps: 1 Only step · pending");
    expect(options).toEqual({ deliverAs: "nextTurn" });
    // not seen yet: the message goes out with the next prompt, and `before_agent_start` marks it then
    expect(rig.env.seen.get(rig.root.sessionId)).toBe(1);
    expect(rig.env.planEdited.has(rig.root.sessionId)).toBe(true);
    expect(viewer.render(100).join("\n")).toContain("revision 2 of 2");
  });

  it("hides the overlay for the dialog, then shows it and takes the focus back", async () => {
    await rig.call("binder_write_plan", { markdown: planDoc("# Plan\n\nOld.\n", [{ n: 1, title: "Only step" }]) });
    const events = join(rig.storageDir, rig.root.rootId, "events.jsonl");
    const plan = JSON.stringify({ id: "pln_ZZZ", type: "plan", ts: "2026-01-01T00:00:00.000Z", session: "x", author: { kind: "agent", name: "main" }, markdown: "# Plan\n\nAgent.\n", steps: [{ n: 1, title: "Only step" }], reset: [] });
    // The editor: writes the file and, meanwhile, the agent stores a newer revision.
    const script = join(rig.tmp, "editor.cjs");
    writeFileSync(script, `const fs = require("fs"); fs.appendFileSync(${JSON.stringify(events)}, ${JSON.stringify(plan + "\n")}); const file = process.argv[2]; fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("Old.", "Mine."));`);
    rig.config.value = { config: { ...rig.config.value.config, editor: `${JSON.stringify(process.execPath)} ${JSON.stringify(script)} {file}` } };
    const sendMessage = vi.fn();
    const { viewer, handle, confirm } = await openOverlay({ sendMessage, getSettings: () => ({}) });
    confirm.mockImplementation(async () => {
      // while the dialog is up, the overlay is hidden
      expect(handle.setHidden).toHaveBeenLastCalledWith(true);
      return true;
    });
    viewer.handleInput("2");
    viewer.handleInput("e");
    await viewer.settled();
    expect(confirm).toHaveBeenCalledWith("Plan changed", "The plan changed while you edited (revision 2 by main). Save yours as revision 3 anyway? It replaces the plan text and the steps.");
    expect(handle.setHidden.mock.calls).toEqual([[true], [false]]);
    expect(handle.focus).toHaveBeenCalledTimes(1);
    expect(handle.focus.mock.invocationCallOrder[0]).toBeGreaterThan(handle.setHidden.mock.invocationCallOrder[1]!);
    expect(readEvents(join(rig.storageDir, rig.root.rootId)).filter((e) => e.type === "plan")).toHaveLength(3);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});
