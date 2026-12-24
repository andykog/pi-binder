import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { derive } from "../src/derive.ts";
import { toDoc } from "../src/plan-doc.ts";
import { storedPlanText } from "../src/plan.ts";
import { DIFF_CAP, normalizePlan, planEditedText } from "../src/view/plan-edit.ts";
import { NO_CHANGES_NOTE, READ_ONLY_NOTE, resetPendingPlans } from "../src/view/actions.ts";
import type { SessionLink } from "../src/view/actions.ts";
import type { RunOptions, RunResult } from "../src/view/system.ts";
import { clipboardCommands, isWebUrl, openCommand, osc52, revealCommand, trashCommand } from "../src/view/system.ts";
import { openCall } from "../src/tools/index.ts";
import { childOf, makeRig, planDoc } from "./tools-helpers.ts";
import type { Rig } from "./tools-helpers.ts";
import { at, ev, goTo, KEYS, makeViewer, writeBinder } from "./tui-helpers.ts";

let rig: Rig;
beforeAll(() => initTheme(undefined, false));
afterEach(() => {
  resetPendingPlans();
  if (rig) rmSync(rig.tmp, { recursive: true, force: true });
});

interface Run {
  command: string;
  args: string[];
  options: RunOptions | undefined;
}

/**
 * A viewer on the rig's own binder, with a fake terminal, a fake program runner and a fake Pi session. `edit` is what
 * "the editor" does to the file it is given (the first quoted path of an editor command).
 */
const SETUP_STEPS = [
  { n: 1, title: "Store and tools" },
  { n: 2, title: "Copy plan" },
  { n: 3, title: "Session lookup" },
];

async function setup(options: { events?: boolean; confirm?: boolean; platform?: NodeJS.Platform; fail?: (run: Run) => RunResult | undefined } = {}) {
  rig = makeRig();
  await rig.call("binder_write_plan", { markdown: planDoc("# The plan\n\nFirst paragraph.\n\nSecond paragraph.\n", SETUP_STEPS) });
  await rig.call("binder_update_step", { step: 1, action: "resolve" });
  await rig.call("binder_update_step", { step: 2, action: "start" });
  await rig.call("binder_add_findings", { findings: [{ title: "Race in manifest", body: "Two writers.\n\nSecond paragraph.", severity: "P1", file: "src/store.ts", line: 12 }, { title: "Gone file", file: "src/gone.ts", line: 3 }] });
  // Finding paths are relative to the cwd of the manifest.
  const cwd = (JSON.parse(readFileSync(join(rig.storageDir, rig.root.rootId, "manifest.json"), "utf8")) as { cwd: string }).cwd;
  mkdirSync(join(cwd, "src"), { recursive: true });
  writeFileSync(join(cwd, "src/store.ts"), "line 1\nline 2\n");
  const note = rig.file("notes/test.txt", "log line 1\nlog line 2\n");
  await rig.call("binder_add_verifications", { verifications: [{ title: "npm test", result: "pass", step: 1, artifacts: [{ path: note, caption: "Test log" }] }] });

  const runs: Run[] = [];
  /** What the fake editor does to its file. */
  const editors: ((file: string) => void)[] = [];
  const run = vi.fn((command: string, args: string[], opts?: RunOptions): RunResult => {
    const entry = { command, args, options: opts };
    runs.push(entry);
    const failed = options.fail?.(entry);
    if (failed) return failed;
    if (opts?.shell) editors.shift()?.(/'([^']+)'/.exec(command)![1]!);
    return { status: 0 };
  });
  const sent: { customType: string; content: string }[] = [];
  const confirm = vi.fn(async (_title: string, _message: string) => options.confirm ?? true);
  const session: SessionLink = {
    call: () => openCall(rig.env, rig.host()),
    send: (customType, content) => void sent.push({ customType, content }),
    confirm,
    piEditor: () => undefined,
  };
  const tmp = join(rig.tmp, "os-tmp");
  const v = makeViewer(rig.storageDir, { view: "binder", rootId: rig.root.rootId }, { rows: 60, currentRootId: rig.root.rootId, session, editor: "ed {file}:{line}", system: { run, tmpdir: tmp, platform: options.platform ?? "linux" } });
  const status = () => v.render(160).at(-3)!.replace(/[│ ]+$/, "").replace(/^│ /, "");
  const footer = () => v.render(160).at(-2)!.replace(/[│ ]+$/, "").replace(/^│ /, "");
  const call = () => openCall(rig.env, rig.host());
  return { v, runs, run, editors, sent, confirm, status, footer, tmp, call, cwd, root: rig.root.rootId };
}

type Rigged = Awaited<ReturnType<typeof setup>>;
const base = `pi-binder-${process.getuid?.()}`;
const edited = (s: Rigged): string => join(s.tmp, base, s.root);
/** The steps of `setup`'s plan. */
const STEPS = [{ n: 1, title: "Store and tools" }, { n: 2, title: "Copy plan" }, { n: 3, title: "Session lookup" }];
/** The plan document with this Markdown and `setup`'s steps. */
const doc = (markdown: string): string => toDoc(markdown, STEPS);
/** What a user does in the editor: replaces the plan text above the first step of the plan document, keeps the steps. */
function setText(file: string, markdown: string): void {
  const current = readFileSync(file, "utf8");
  const steps = current.slice(current.indexOf("<!--[ step"));
  writeFileSync(file, markdown === "" ? steps : `${markdown.trimEnd()}\n\n${steps}`);
}

describe("the editor command and the TUI around it", () => {
  it("stops the TUI, runs the editor from the config with {file} and {line}, starts it again and redraws", async () => {
    const s = await setup();
    s.v.press("4");
    goTo(s.v, "Finding: Race in manifest");
    s.v.press("e");
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0]).toMatchObject({ command: `ed '${join(s.cwd, "src/store.ts")}':12`, args: [], options: { shell: true, inherit: true } });
    const order = [s.v.tui.stop.mock.invocationCallOrder[0]!, s.v.tui.start.mock.invocationCallOrder[0]!, s.v.tui.requestRender.mock.invocationCallOrder.at(-1)!];
    expect(order[0]).toBeLessThan(s.run.mock.invocationCallOrder[0]!);
    expect(s.run.mock.invocationCallOrder[0]!).toBeLessThan(order[1]!);
    expect(order[1]).toBeLessThan(order[2]!);
    expect(s.v.tui.requestRender).toHaveBeenCalledWith(true);
    expect(s.v.viewer.current).toBe("binder"); // the overlay stays open
    expect(s.status()).toBe("");
    s.v.press(KEYS.down); // and keeps the keys
    expect(s.v.selected()).toBeDefined();
  });

  it("starts the TUI again when the editor fails, and says what happened", async () => {
    const s = await setup({ fail: () => ({ status: null, error: "spawn ENOENT" }) });
    s.v.press("4");
    goTo(s.v, "Finding: Race in manifest");
    s.v.press("e");
    expect(s.v.tui.start).toHaveBeenCalledTimes(1);
    expect(s.status()).toBe("Could not start the editor: spawn ENOENT");
    const t = await setup({ fail: () => ({ status: 2 }) });
    t.v.press("4");
    goTo(t.v, "Finding: Race in manifest");
    t.v.press("e");
    expect(t.status()).toBe("The editor exited with code 2.");
  });

  it("uses Pi's externalEditor setting without a line when the config has no editor", async () => {
    const s = await setup();
    const withPi = makeViewer(rig.storageDir, { view: "binder", rootId: rig.root.rootId }, {
      rows: 60,
      currentRootId: rig.root.rootId,
      session: { call: () => openCall(rig.env, rig.host()), send: () => {}, confirm: async () => true, piEditor: () => "nvim" },
      system: { run: s.run, tmpdir: s.tmp, platform: "linux" },
    });
    withPi.press("4");
    goTo(withPi, "Finding: Race in manifest");
    withPi.press("e");
    expect(s.runs.at(-1)!.command).toBe(`nvim '${join(s.cwd, "src/store.ts")}'`);
  });
});

describe("what e opens", () => {
  it("a finding with a file: the file at the line, relative to the manifest's cwd", async () => {
    const s = await setup();
    s.v.press("4");
    goTo(s.v, "Finding: Race in manifest");
    expect(s.footer()).toContain("e editor");
    s.v.press("e");
    expect(s.runs[0]!.command).toContain(`${join(s.cwd, "src/store.ts")}':12`);
  });

  it("the → file:line link: Enter opens the file at the line", async () => {
    const s = await setup();
    s.v.press("4");
    goTo(s.v, "Finding: Race in manifest");
    s.v.press(KEYS.enter);
    goTo(s.v, "→ src/store.ts:12");
    expect(s.footer()).toBe("↑↓ move · Enter open in editor · y copy path · r reveal · p parent");
    s.v.press(KEYS.enter);
    expect(s.runs[0]!.command).toContain(`${join(s.cwd, "src/store.ts")}':12`);
  });

  it("a missing file shows an error line and runs nothing", async () => {
    const s = await setup();
    s.v.press("4");
    goTo(s.v, "Finding: Gone file");
    s.v.press("e");
    expect(s.status()).toBe(`File not found: ${join(s.cwd, "src/gone.ts")}`);
    expect(s.runs).toEqual([]);
    expect(s.v.tui.stop).not.toHaveBeenCalled();
  });

  it("an artifact: the stored file itself, with no line", async () => {
    const s = await setup();
    s.v.press("6");
    expect(s.footer()).toBe("↑↓ move · Space first lines · e editor · o open · r reveal · y copy path");
    s.v.press("e");
    expect(s.runs[0]!.command).toMatch(/^ed '.*\/artifacts\/[0-9a-f]{12}-test\.txt':1$/);
    expect(readFileSync(/'([^']+)'/.exec(s.runs[0]!.command)![1]!, "utf8")).toBe("log line 1\nlog line 2\n");
    expect(s.status()).toBe(""); // the stored file is the binder's record, but it is no temp copy
  });

  it("any other entry: its body, in a read-only temp file, and the status line says it changes nothing", async () => {
    const s = await setup();
    s.v.press("4");
    goTo(s.v, "Finding: Race in manifest");
    // a finding with a file opens the file; a check opens its body
    s.v.press("1");
    goTo(s.v, "Check: npm test");
    s.editors.push((file) => {
      expect(readFileSync(file, "utf8")).toBe("Check: npm test · step 1\n"); // a check without a body: its title
      expect(statSync(file).mode & 0o222).toBe(0); // read-only
      expect(dirname(file)).toBe(edited(s));
    });
    s.v.press("e");
    expect(s.runs).toHaveLength(1);
    expect(s.status()).toBe(READ_ONLY_NOTE);
  }, 10000);

  it("the body is the whole text, not the 12 lines that the row shows", async () => {
    const s = await setup();
    const long = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join("\n\n");
    await rig.call("binder_add_records", { records: [{ type: "note", title: "Long note", body: long }] });
    s.v.press("1");
    goTo(s.v, "Note: Long note");
    s.v.press(KEYS.enter);
    expect(s.v.text()).toContain("▸ ");
    let content = "";
    s.editors.push((file) => void (content = readFileSync(file, "utf8")));
    s.v.press("e");
    expect(content).toContain("Line 30");
    expect(content).toBe(`${long}\n`);
  });

  it("Plan edits: the diff that is shown, read-only", async () => {
    const s = await setup();
    await rig.call("binder_write_plan", { markdown: planDoc("# The plan\n\nFirst paragraph.\n\nChanged paragraph.\n", SETUP_STEPS) });
    s.v.press("2", "d");
    let content = "";
    s.editors.push((file) => void (content = readFileSync(file, "utf8")));
    s.v.press("e");
    expect(content).toContain("Plan edits · revision 2 of 2");
    expect(content).toMatch(/- *5 Second paragraph\./);
    expect(content).toMatch(/\+ *5 Changed paragraph\./);
    expect(s.status()).toBe(READ_ONLY_NOTE);
    expect(statSync(join(edited(s), "plan-edits-revision-2.diff")).mode & 0o222).toBe(0);
  });

  it("the plan of another binder opens as a read-only copy; nothing is edited", async () => {
    const s = await setup();
    writeBinder(rig.storageDir, "other-root", [ev("plan", { ...at("09:00"), markdown: "# Other plan\n", steps: [{ n: 1, title: "X" }], reset: [] })]);
    const o = makeViewer(rig.storageDir, { view: "binder", rootId: "other-root" }, { rows: 60, currentRootId: rig.root.rootId, session: { call: () => openCall(rig.env, rig.host()), send: () => {}, confirm: async () => true, piEditor: () => undefined }, system: { run: s.run, tmpdir: s.tmp, platform: "linux" }, editor: "ed {file}" });
    let content = "";
    o.press("2");
    s.editors.push((file) => {
      content = readFileSync(file, "utf8");
      writeFileSync(join(dirname(file), "other.txt"), "x");
    });
    o.press("e");
    await o.viewer.settled();
    expect(content).toBe(toDoc("# Other plan\n", [{ n: 1, title: "X" }]));
    const file = join(s.tmp, base, "other-root", "plan-revision-1.md");
    expect(statSync(file).mode & 0o222).toBe(0);
    expect(o.text()).toContain("changes you make do not change the binder");
    expect(derive(rig.events()).revisions).toHaveLength(1);
    expect(s.sent).toEqual([]);
  });
});

describe("editing the plan", () => {
  const planFile = (s: Rigged) => join(edited(s), "plan.md");

  it("opens the latest revision as a writable plan.md", async () => {
    const s = await setup();
    s.v.press("2");
    let before = "";
    let mode = 0;
    s.editors.push((file) => {
      before = readFileSync(file, "utf8");
      mode = statSync(file).mode;
      expect(file).toBe(planFile(s));
    });
    s.v.press("e");
    await s.v.viewer.settled();
    expect(before).toBe(doc("# The plan\n\nFirst paragraph.\n\nSecond paragraph.\n"));
    expect(mode & 0o200).not.toBe(0);
    expect(s.status()).toBe(NO_CHANGES_NOTE);
    expect(derive(rig.events()).revisions).toHaveLength(1);
    expect(s.sent).toEqual([]);
  });

  it("works from the Steps tab too, on a step row", async () => {
    const s = await setup();
    s.v.press("3");
    goTo(s.v, "Copy plan");
    s.editors.push((file) => setText(file, "# The plan\n\nEdited from the steps tab.\n"));
    s.v.press("e");
    await s.v.viewer.settled();
    expect(derive(rig.events()).revisions.at(-1)!.markdown).toBe("# The plan\n\nEdited from the steps tab.");
  });

  it("stores a revision with the new Markdown, the current steps and the user as author; tells the agent; moves the last seen revision", async () => {
    const s = await setup();
    s.v.press("2");
    s.editors.push((file) => setText(file, "# The plan\n\nFirst paragraph.\n\nA better second paragraph.\n"));
    s.v.press("e");
    await s.v.viewer.settled();

    const d = derive(rig.events());
    expect(d.revisions).toHaveLength(2);
    const rev = d.revisions[1]!;
    expect(rev.markdown).toBe("# The plan\n\nFirst paragraph.\n\nA better second paragraph.");
    expect(rev.event.author).toEqual({ kind: "human", name: "User" });
    expect(rev.steps.map((x) => x.title)).toEqual(["Store and tools", "Copy plan", "Session lookup"]);
    expect(rev.changes).toEqual([]); // the steps and their statuses are unchanged
    expect(d.currentSteps.map((x) => x.status)).toEqual(["done", "in_progress", "pending"]);
    expect(s.status()).toBe("Saved as revision 2. The agent is told with your next prompt.");
    expect(s.v.text()).toContain("revision 2 of 2"); // the viewer shows it

    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.customType).toBe("binder-plan-edited");
    const lines = s.sent[0]!.content.split("\n");
    expect(lines[0]).toBe("The user edited the plan.");
    expect(lines[1]).toBe("Diff:");
    expect(s.sent[0]!.content).toMatch(/- *5 Second paragraph\./);
    expect(s.sent[0]!.content).toMatch(/\+ *5 A better second paragraph\./);
    expect(lines.slice(-3)).toEqual([
      "If the steps no longer match the plan, change them with binder_edit_plan.",
      "Check whether any step status is now wrong and fix it with binder_update_step.",
      "If you keep a copy of the plan in a file, update it.",
    ]);
    expect(lines.at(-4)).toBe("Steps: 1 Store and tools · done  2 Copy plan · in progress  3 Session lookup · pending");
    // the message is only sent: the agent has it with its next prompt (`before_agent_start`)
    expect(rig.env.seen.get(rig.root.sessionId)).toBe(1);
    expect(rig.env.planEdited.has(rig.root.sessionId)).toBe(true);
  });

  it("is not rejected by the stale-plan check, and is not the agent's write (no open-items message)", async () => {
    const s = await setup();
    // another session (a child) changed the plan: the root session's last seen revision is behind
    const child = childOf(rig);
    await rig.call("binder_write_plan", { markdown: planDoc("# The plan\n\nChild's version.\n", SETUP_STEPS) }, rig.host(child));
    expect(rig.env.seen.get(rig.root.sessionId)).toBe(1);
    rig.env.wrote.delete(rig.root.sessionId);
    s.v.press("2"); // the viewer reads revision 2, so there is nothing newer to ask about
    s.editors.push((file) => setText(file, "# The plan\n\nUser's version.\n"));
    s.v.press("e");
    await s.v.viewer.settled();
    expect(s.confirm).not.toHaveBeenCalled();
    expect(derive(rig.events()).revisions.map((r) => r.markdown)).toEqual(["# The plan\n\nFirst paragraph.\n\nSecond paragraph.", "# The plan\n\nChild's version.", "# The plan\n\nUser's version."]);
    expect(rig.env.wrote.has(rig.root.sessionId)).toBe(false);
    expect(rig.env.seen.get(rig.root.sessionId)).toBe(1); // the agent has not been told yet
  });

  it("asks before it overwrites a revision that came in while the editor was open; yes stores it as the next revision", async () => {
    const s = await setup({ confirm: true });
    s.v.press("2");
    s.editors.push((file) => {
      openCall(rig.env, rig.host()).binder.append({ type: "plan", markdown: "# The plan\n\nThe agent's text.\n", steps: [{ n: 1, title: "Store and tools" }, { n: 2, title: "Copy plan" }, { n: 3, title: "Session lookup" }], reset: [] });
      setText(file, "# The plan\n\nMy text.\n");
    });
    s.v.press("e");
    await s.v.viewer.settled();
    expect(s.confirm).toHaveBeenCalledWith("Plan changed", "The plan changed while you edited (revision 2 by main). Save yours as revision 3 anyway? It replaces the plan text and the steps.");
    const d = derive(rig.events());
    expect(d.revisions).toHaveLength(3);
    expect(d.revisions[2]!.markdown).toBe("# The plan\n\nMy text.\n");
    expect(d.revisions[2]!.event.author).toEqual({ kind: "human", name: "User" });
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.content).toContain("The agent's text.");
  });

  it("asks again when another revision comes in while the question is on screen", async () => {
    const s = await setup({ confirm: false });
    const agent = (markdown: string) => openCall(rig.env, rig.host()).binder.append({ type: "plan", markdown, steps: [{ n: 1, title: "Store and tools" }], reset: [] });
    s.v.press("2");
    s.editors.push((file) => {
      agent("# The plan\n\nSecond.\n");
      setText(file, "# The plan\n\nMy text.\n");
    });
    s.confirm.mockImplementationOnce(async () => (agent("# The plan\n\nThird.\n"), true));
    s.v.press("e");
    await s.v.viewer.settled();
    expect(s.confirm).toHaveBeenCalledTimes(2);
    expect(s.confirm.mock.calls[1]![1]).toContain("(revision 3 by main)");
    expect(derive(rig.events()).revisions.at(-1)!.markdown).toBe("# The plan\n\nThird.\n");
  });

  it("on no, nothing is stored and the file stays; R reads it again (here with yes)", async () => {
    const s = await setup({ confirm: false });
    s.v.press("2");
    s.editors.push((file) => {
      openCall(rig.env, rig.host()).binder.append({ type: "plan", markdown: "# The plan\n\nThe agent's text.\n", steps: [{ n: 1, title: "Store and tools" }], reset: [] });
      setText(file, "# The plan\n\nMy text.\n");
    });
    s.v.press("e");
    await s.v.viewer.settled();
    expect(s.confirm).toHaveBeenCalledTimes(1);
    expect(derive(rig.events()).revisions).toHaveLength(2);
    expect(s.sent).toEqual([]);
    expect(readFileSync(planFile(s), "utf8")).toBe(doc("# The plan\n\nMy text.\n")); // kept
    expect(s.status()).toContain("Not saved");
    expect(s.v.render(120).at(-2)).toContain("R read file");

    s.confirm.mockResolvedValueOnce(true);
    s.v.press("R");
    await s.v.viewer.settled();
    expect(s.confirm).toHaveBeenCalledTimes(2);
    expect(derive(rig.events()).revisions.at(-1)!.markdown).toBe("# The plan\n\nMy text.\n");
  });

  it("R reads the file again after an editor that returned at once (a GUI without --wait)", async () => {
    const s = await setup();
    s.v.press("2");
    s.v.press("e"); // the editor "exits" without a change
    await s.v.viewer.settled();
    expect(s.status()).toBe(NO_CHANGES_NOTE);
    s.v.press("R");
    await s.v.viewer.settled();
    expect(s.status()).toBe(NO_CHANGES_NOTE); // still no change

    setText(planFile(s), "# The plan\n\nSaved later in the GUI.\n");
    s.v.press("R");
    await s.v.viewer.settled();
    expect(s.status()).toBe("Saved as revision 2. The agent is told with your next prompt.");
    expect(derive(rig.events()).revisions).toHaveLength(2);
    s.v.press("R");
    await s.v.viewer.settled();
    expect(s.status()).toBe(NO_CHANGES_NOTE); // read once
    expect(derive(rig.events()).revisions).toHaveLength(2);
    expect(s.sent).toHaveLength(1);
  });

  it("R does nothing without a plan file; `r` is not R", async () => {
    const s = await setup();
    s.v.press("2", "R");
    expect(s.status()).toBe("");
    expect(s.runs).toEqual([]);
  });

  it("an editor that adds a final newline is not a change", async () => {
    const s = await setup();
    s.v.press("2");
    s.editors.push((file) => writeFileSync(file, `${readFileSync(file, "utf8")}\n\n`));
    s.v.press("e");
    await s.v.viewer.settled();
    expect(s.status()).toBe(NO_CHANGES_NOTE);
    expect(normalizePlan("a\r\nb \n\n")).toBe("a\nb");
  });

  it("an empty plan text is stored when there are steps; the edit keeps the steps", async () => {
    const s = await setup();
    s.v.press("2");
    s.editors.push((file) => setText(file, ""));
    s.v.press("e");
    await s.v.viewer.settled();
    const d = derive(rig.events());
    expect(d.revisions.at(-1)!.markdown).toBe("");
    expect(d.currentSteps).toHaveLength(3);
  });

  it("edits the steps in the same document: rename, add (a number used twice gets a free one), remove, reorder; statuses of continuing steps stay", async () => {
    const s = await setup();
    s.v.press("2");
    s.editors.push((file) =>
      writeFileSync(
        file,
        readFileSync(file, "utf8")
          .replace("## Copy plan", "## Copy the plan\n\nWith **statuses**.")
          .replace(/<!--\[ step 3 \]-->\n## Session lookup\n/, "")
          .replace("<!--[ step 1 ]-->", "<!--[ step 1 ]-->\n## Docs\n\n<!--[ step 1 ]-->"),
      ),
    );
    s.v.press("e");
    await s.v.viewer.settled();
    const d = derive(rig.events());
    expect(d.revisions).toHaveLength(2);
    expect(d.revisions[1]!.markdown).toBe("# The plan\n\nFirst paragraph.\n\nSecond paragraph."); // unchanged, exactly
    expect(d.currentSteps.map((x) => [x.n, x.title, x.description, x.status])).toEqual([
      [4, "Docs", undefined, "pending"],
      [1, "Store and tools", undefined, "done"],
      [2, "Copy the plan", "With **statuses**.", "pending"], // its title changed: reset
    ]);
    const message = s.sent[0]!.content;
    expect(s.status()).toBe('Saved as revision 2. Step number 1 was used twice: "Docs" is now step 4. The agent is told with your next prompt.');
    expect(message).toMatch(/\+ *\d+ <!--\[ step 4 \]-->/); // the diff is of stored revisions: the new step has its new number
    expect(message).toMatch(/- *\d+ ## Session lookup/);
    expect(message).toContain("Steps: 4 Docs · pending  1 Store and tools · done  2 Copy the plan · pending");
    expect(message).toContain("Step 2 was reset to pending because the user changed its title.");
  });

  it("a document it can't read is not saved: the status line says why, the file is kept for R", async () => {
    const s = await setup();
    s.v.press("2");
    let written = "";
    s.editors.push((file) => writeFileSync(file, (written = readFileSync(file, "utf8").replace("Second paragraph.", "```sh\nunclosed"))));
    s.v.press("e");
    await s.v.viewer.settled();
    expect(s.status()).toContain("Not saved: line 5: this code fence is never closed");
    expect(derive(rig.events()).revisions).toHaveLength(1);
    expect(s.sent).toEqual([]);
    expect(readFileSync(planFile(s), "utf8")).toBe(written);
  });

  it("when the session can't open its binder, the plan opens read-only and the status line says why", async () => {
    const s = await setup();
    const v = makeViewer(rig.storageDir, { view: "binder", rootId: rig.root.rootId }, {
      rows: 60,
      currentRootId: rig.root.rootId,
      session: { call: () => { throw new Error("no session file"); }, send: () => {}, confirm: async () => true, piEditor: () => undefined },
      editor: "ed {file}",
      system: { run: s.run, tmpdir: s.tmp, platform: "linux" },
    });
    v.press("2", "e");
    await v.viewer.settled();
    expect(v.text(240)).toContain("(this session can't write its binder: no session file)");
    expect(statSync(join(edited(s), "plan-revision-1.md")).mode & 0o222).toBe(0);
  });

  it("without a plan there is nothing to edit", async () => {
    const s = await setup();
    writeBinder(rig.storageDir, "no-plan", [ev("note", { title: "x" })]);
    const v = makeViewer(rig.storageDir, { view: "binder", rootId: "no-plan" }, { rows: 60, session: { call: () => openCall(rig.env, rig.host()), send: () => {}, confirm: async () => true, piEditor: () => undefined }, system: { run: s.run, tmpdir: s.tmp, platform: "linux" } });
    v.press("2", "e");
    expect(v.text()).toContain("No plan.");
    expect(s.runs).toEqual([]);
  });
});

describe("resetting the plan to a revision (r in Plan edits)", () => {
  /** Revision 2 changes the text, renames step 2 and adds step 4. */
  const revise = () =>
    rig.call("binder_write_plan", {
      markdown: planDoc("# The plan\n\nRewritten.\n", [{ n: 1, title: "Store and tools" }, { n: 2, title: "Copy the plan" }, { n: 3, title: "Session lookup" }, { n: 4, title: "Docs" }]),
    });

  it("after a yes, stores the revision's text and steps as the next revision by the user, tells the agent, and shows the plan", async () => {
    const s = await setup();
    await revise();
    s.v.press("2", "d");
    expect(s.footer()).not.toContain("reset"); // the latest revision
    s.v.press("-");
    expect(s.footer()).toContain("r reset plan to this");
    s.v.press("r");
    await s.v.viewer.settled();
    expect(s.confirm).toHaveBeenCalledWith("Reset the plan", "Reset the plan to revision 1? Its text and steps are saved as revision 3. Steps that continue keep their status.");
    const d = derive(rig.events());
    const rev = d.revisions.at(-1)!;
    expect(rev.revision).toBe(3);
    expect(rev.markdown).toBe(d.revisions[0]!.markdown);
    expect(rev.steps).toEqual(d.revisions[0]!.steps);
    expect(rev.event.author).toEqual({ kind: "human", name: "User" });
    expect(d.currentSteps.map((x) => [x.n, x.status])).toEqual([[1, "done"], [2, "pending"], [3, "pending"]]); // step 2 was renamed back: reset
    expect(s.status()).toBe("Plan reset to revision 1, saved as revision 3. The agent is told with your next prompt.");
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.content.split("\n")[0]).toBe("The user reset the plan to revision 1.");
    expect(s.sent[0]!.content).toContain("Step 2 was reset to pending because the user changed its title.");
    expect(s.v.text()).not.toContain("Plan edits");
    expect(s.v.text()).toContain("revision 3 of 3");
  });

  it("on no, nothing is stored", async () => {
    const s = await setup({ confirm: false });
    await revise();
    s.v.press("2", "d", "-", "r");
    await s.v.viewer.settled();
    expect(derive(rig.events()).revisions).toHaveLength(2);
    expect(s.status()).toBe("Not reset.");
    expect(s.sent).toEqual([]);
    expect(s.v.text()).toContain("Plan edits · revision 1 of 2");
  });
});

describe("the message to the agent", () => {
  const steps = [{ n: 1, title: "A", status: "done" }, { n: 2, title: "B", status: "in_progress" }] as never;

  it("has the diff, the steps with statuses and the three instructions", () => {
    const text = planEditedText("one\ntwo\n", "one\n2\n", steps);
    expect(text.split("\n")).toEqual([
      "The user edited the plan.",
      "Diff:",
      " 1 one",
      "-2 two",
      "+2 2",
      "Steps: 1 A · done  2 B · in progress",
      "If the steps no longer match the plan, change them with binder_edit_plan.",
      "Check whether any step status is now wrong and fix it with binder_update_step.",
      "If you keep a copy of the plan in a file, update it.",
    ]);
  });

  it("says so when the plan has no steps", () => {
    expect(planEditedText("a", "b", [])).toContain("\nSteps: none.\n");
  });

  it("is capped at about 4 KB: above it the diff is left out and the agent is told to read the plan", () => {
    const small = planEditedText("a\n", "b\n", steps);
    expect(small).toContain("Diff:");
    const big = planEditedText("", `${"x".repeat(100)}\n`.repeat(60), steps);
    expect(Buffer.byteLength(big, "utf8")).toBeLessThan(DIFF_CAP);
    expect(big).toContain("The diff is too large to show here: read the plan with binder_read_plan.");
    expect(big).not.toContain("Diff:");
    expect(big).not.toContain("xxxxxxxxxx");
  });
});

describe("o, r and y", () => {
  it("o opens the artifact with the OS opener, r reveals it, y copies its absolute path (Linux)", async () => {
    const s = await setup({ platform: "linux" });
    s.v.press("6");
    const file = readdirSync(join(rig.storageDir, rig.root.rootId, "artifacts"))[0]!;
    const path = join(rig.storageDir, rig.root.rootId, "artifacts", file);
    s.v.press("o");
    expect(s.runs.at(-1)).toMatchObject({ command: "xdg-open", args: [path] });
    s.v.press("r");
    expect(s.runs.at(-1)).toMatchObject({ command: "xdg-open", args: [dirname(path)] });
    s.v.press("y");
    expect(s.runs.at(-1)).toMatchObject({ command: "xclip", args: ["-selection", "clipboard"], options: { input: path } });
    expect(s.status()).toBe(`Copied the path: ${path}`);
  });

  it("y falls back to an OSC 52 sequence when no clipboard program works", async () => {
    const written: string[] = [];
    const s = await setup({ fail: (r) => (r.options?.input !== undefined ? { status: null, error: "ENOENT" } : undefined) });
    const v = makeViewer(rig.storageDir, { view: "binder", rootId: rig.root.rootId }, { rows: 60, system: { run: s.run, write: (t) => void written.push(t), tmpdir: s.tmp, platform: "linux" } });
    v.press("6", "y");
    expect(s.runs.filter((r) => r.options?.input !== undefined).map((r) => r.command)).toEqual(["xclip", "xsel", "wl-copy"]);
    expect(written.at(-1)).toMatch(/^\x1b\]52;c;[A-Za-z0-9+/=]+\x07$/);
    expect(v.text()).toContain("Copied the path with the terminal");
  });

  it("y in the binder list copies the session id of the binder on the selected row", async () => {
    const s = await setup();
    s.v.press("l", "y");
    expect(s.runs.at(-1)).toMatchObject({ command: "xclip", options: { input: s.root } });
    expect(s.status()).toBe(`Copied the session id: ${s.root}`);
  });

  it("y on a → file:line link copies the absolute path, also when the file is missing; r needs the file; o does nothing", async () => {
    const s = await setup();
    s.v.press("4");
    goTo(s.v, "Finding: Gone file");
    s.v.press(KEYS.enter);
    goTo(s.v, "→ src/gone.ts:3");
    s.v.press("y");
    expect(s.runs.at(-1)).toMatchObject({ command: "xclip", options: { input: join(s.cwd, "src/gone.ts") } });
    const count = s.runs.length;
    s.v.press("o"); // o is for artifacts: a path that an agent wrote is not handed to the OS opener
    expect(s.status()).toBe("");
    expect(s.footer()).not.toContain("o open");
    s.v.press("r");
    expect(s.status()).toBe(`File not found: ${join(s.cwd, "src/gone.ts")}`);
    expect(s.runs).toHaveLength(count);
  });

  it("o does nothing on a → file:line link even when the file exists", async () => {
    const s = await setup();
    s.v.press("4");
    goTo(s.v, "Finding: Race in manifest");
    s.v.press(KEYS.enter);
    goTo(s.v, "→ src/store.ts:12");
    s.v.press("o");
    expect(s.runs).toEqual([]);
    s.v.press("r");
    expect(s.runs.at(-1)).toMatchObject({ command: "xdg-open", args: [join(s.cwd, "src")] });
  });

  it("an image can be opened but not edited", async () => {
    const s = await setup();
    const shot = rig.file("shot.png", "not really a png");
    await rig.call("binder_add_records", { records: [{ type: "note", title: "Screenshot", artifacts: [{ path: shot }] }] });
    s.v.press("6");
    goTo(s.v, "shot.png");
    expect(s.footer()).toBe("↑↓ move · Space preview · o open · r reveal · y copy path");
    s.v.press("e");
    expect(s.status()).toBe("An image: press `o` to open it.");
    expect(s.runs).toEqual([]);
  });

  it("a failing opener is reported", async () => {
    const s = await setup({ fail: (r) => (r.command === "xdg-open" ? { status: 3 } : undefined) });
    s.v.press("6", "o");
    expect(s.status()).toBe("Could not open the file: xdg-open exited with code 3.");
  });

  it("the keys do nothing on rows that are not a file", async () => {
    const s = await setup();
    s.v.press("1", "o", "r", "y");
    expect(s.runs).toEqual([]);
  });
});

describe("commands per platform", () => {
  it("opens with open, rundll32 and xdg-open", () => {
    expect(openCommand("/a/b.png", "darwin")).toEqual({ command: "open", args: ["/a/b.png"] });
    // not through `cmd`, which reads `&` in a URL or path as a command
    expect(openCommand("C:\\a\\b.png", "win32")).toEqual({ command: "rundll32", args: ["url.dll,FileProtocolHandler", "C:\\a\\b.png"] });
    expect(openCommand("https://x/?a=1&b=2", "win32").command).not.toBe("cmd");
    expect(openCommand("/a/b.png", "linux")).toEqual({ command: "xdg-open", args: ["/a/b.png"] });
  });

  it("reveals with open -R, explorer /select, and the containing folder on Linux", () => {
    expect(revealCommand("/a/b.png", "darwin")).toEqual({ command: "open", args: ["-R", "/a/b.png"] });
    expect(revealCommand("C:\\a\\b.png", "win32")).toEqual({ command: "explorer", args: ["/select,C:\\a\\b.png"] });
    expect(revealCommand("/a/b.png", "linux")).toEqual({ command: "xdg-open", args: ["/a"] });
  });

  it("trashes with Apple's trash, the Recycle Bin through PowerShell, and gio", () => {
    expect(trashCommand("/a/b", "darwin")).toEqual({ command: "/usr/bin/trash", args: ["/a/b"] });
    expect(trashCommand("/a/b", "linux")).toEqual({ command: "gio", args: ["trash", "/a/b"] });
    const win = trashCommand("C:\\Users\\o'neil\\x’y", "win32");
    expect(win.command).toBe("powershell");
    // a quote in a single-quoted PowerShell string, also a typographic one, is written twice
    expect(win.args.at(-1)).toContain("DeleteDirectory('C:\\Users\\o''neil\\x’’y', 'OnlyErrorDialogs', 'SendToRecycleBin')");
  });

  it("copies with pbcopy, clip, and wl-copy or xclip by session type", () => {
    expect(clipboardCommands("darwin", {})).toEqual([{ command: "pbcopy", args: [] }]);
    expect(clipboardCommands("win32", {})).toEqual([{ command: "clip", args: [] }]);
    expect(clipboardCommands("linux", { WAYLAND_DISPLAY: "wayland-0" })[0]).toEqual({ command: "wl-copy", args: [] });
    expect(clipboardCommands("linux", {})[0]).toEqual({ command: "xclip", args: ["-selection", "clipboard"] });
    expect(osc52("/a b")).toBe(`\x1b]52;c;${Buffer.from("/a b").toString("base64")}\x07`);
  });

  it("the viewer picks the command by platform", async () => {
    const s = await setup({ platform: "darwin" });
    s.v.press("6", "o");
    expect(s.runs.at(-1)!.command).toBe("open");
    s.v.press("r");
    expect(s.runs.at(-1)!.args[0]).toBe("-R");
    s.v.press("y");
    expect(s.runs.at(-1)!.command).toBe("pbcopy");
    const w = await setup({ platform: "win32" });
    w.v.press("6", "r");
    expect(w.runs.at(-1)!.command).toBe("explorer");
    expect(w.status()).toBe(""); // explorer exits with 1 although it worked: only a start error counts
  });
});

describe("links to web pages", () => {
  it("only http and https links are opened", () => {
    expect(["https://github.com/a/b/pull/7", "http://localhost:3000/x?a=1&b=2", "HTTPS://X.org"].map(isWebUrl)).toEqual([true, true, true]);
    expect(["file:///Applications/Calc.app", "javascript:alert(1)", "calc", "ftp://x", " https://x"].map(isWebUrl)).toEqual([false, false, false, false, false]);
  });

  const pr = (url: string, platform: NodeJS.Platform = "linux") => {
    const dir = join(rig.tmp, "pr-binder");
    writeBinder(dir, "pr", [ev("meta", { ...at("09:00"), key: "pr", value: url, number: 7 })]);
    const runs: Run[] = [];
    const run = (command: string, args: string[], options?: RunOptions): RunResult => (runs.push({ command, args, options }), { status: 0 });
    const v = makeViewer(dir, { view: "binder", rootId: "pr" }, { rows: 30, system: { run, platform } });
    v.press(KEYS.enter);
    goTo(v, "→ ");
    v.press(KEYS.enter);
    return { v, runs, status: () => v.render(100).at(-3)!.replace(/[│ ]+$/, "").replace(/^│ /, "") };
  };

  it("Enter on a web link opens it; on Windows without cmd", async () => {
    rig = makeRig();
    const linux = pr("https://github.com/ak/pi-binder/pull/7/files?a=1&b=2");
    expect(linux.runs).toEqual([{ command: "xdg-open", args: ["https://github.com/ak/pi-binder/pull/7/files?a=1&b=2"], options: undefined }]);
    const win = pr("https://x/&calc", "win32");
    expect(win.runs).toEqual([{ command: "rundll32", args: ["url.dll,FileProtocolHandler", "https://x/&calc"], options: undefined }]);
  });

  it("Enter on any other link says `Not a web link` and runs nothing", async () => {
    rig = makeRig();
    for (const url of ["file:///Applications/Calc.app", "javascript:alert(1)"]) {
      const { runs, status } = pr(url);
      expect(runs).toEqual([]);
      expect(status()).toBe("Not a web link");
    }
  });
});

describe("the temp folders", () => {
  /** `e` on a check: its body goes to a temp file. */
  const press = async (prepare: (tmp: string, s: Rigged) => void, system: Partial<{ uid: number | undefined }> = {}) => {
    const s = await setup();
    prepare(s.tmp, s);
    const v = makeViewer(rig.storageDir, { view: "binder", rootId: rig.root.rootId }, { rows: 60, system: { run: s.run, tmpdir: s.tmp, platform: "linux", ...system } });
    v.press("1");
    goTo(v, "Check: npm test");
    v.press("e");
    return { s, v, status: () => v.render(400).at(-3)!.replace(/[│ ]+$/, "").replace(/^│ /, "") };
  };

  it("are made private (0700) and used", async () => {
    const { s } = await press(() => {});
    expect(s.runs).toHaveLength(1);
    expect(statSync(join(s.tmp, base)).mode & 0o777).toBe(0o700);
    expect(statSync(edited(s)).mode & 0o777).toBe(0o700);
  });

  it("are refused when pi-binder is a symlink", async () => {
    const { s, status } = await press((tmp) => {
      mkdirSync(join(tmp, "elsewhere"), { recursive: true, mode: 0o700 });
      symlinkSync(join(tmp, "elsewhere"), join(tmp, base));
    });
    expect(s.runs).toEqual([]);
    expect(status()).toContain("is not a private folder of yours");
    expect(readdirSync(join(s.tmp, "elsewhere"))).toEqual([]);
  });

  it("are refused when the binder's folder is a symlink", async () => {
    const { s, status } = await press((tmp, s) => {
      mkdirSync(join(tmp, base), { recursive: true, mode: 0o700 });
      mkdirSync(join(tmp, "elsewhere"), { recursive: true, mode: 0o700 });
      symlinkSync(join(tmp, "elsewhere"), join(tmp, base, s.root));
    });
    expect(s.runs).toEqual([]);
    expect(status()).toContain("is not a private folder of yours");
    expect(readdirSync(join(s.tmp, "elsewhere"))).toEqual([]);
  });

  it("are refused when others can enter them", async () => {
    const { s, status } = await press((tmp) => {
      mkdirSync(join(tmp, base), { recursive: true });
      chmodSync(join(tmp, base), 0o755);
    });
    expect(s.runs).toEqual([]);
    expect(status()).toContain("is not a private folder of yours");
  });

  it("are refused when another user owns them", async () => {
    const { s, status } = await press(() => {}, { uid: (process.getuid?.() ?? 0) + 1 });
    expect(s.runs).toEqual([]);
    expect(status()).toContain("is not a private folder of yours");
  });

  it("the plan file is not written into one either", async () => {
    const s = await setup();
    mkdirSync(join(s.tmp, "elsewhere"), { recursive: true, mode: 0o700 });
    symlinkSync(join(s.tmp, "elsewhere"), join(s.tmp, base));
    s.v.press("2", "e");
    await s.v.viewer.settled();
    expect(s.runs).toEqual([]);
    expect(s.v.render(400).at(-3)).toContain("is not a private folder of yours");
    expect(readdirSync(join(s.tmp, "elsewhere"))).toEqual([]);
  });
});

describe("a plan edit that stays pending", () => {
  const planFile = (s: Rigged) => join(edited(s), "plan.md");
  /** Another viewer on the same binder, as after closing and reopening /binder. */
  const reopen = (s: Rigged) =>
    makeViewer(rig.storageDir, { view: "binder", rootId: rig.root.rootId }, {
      rows: 60,
      currentRootId: rig.root.rootId,
      session: { call: () => openCall(rig.env, rig.host()), send: (customType, content) => void s.sent.push({ customType, content }), confirm: s.confirm, piEditor: () => undefined },
      editor: "ed {file}:{line}",
      system: { run: s.run, tmpdir: s.tmp, platform: "linux" },
    });

  it("survives closing the overlay: R works after reopening", async () => {
    const s = await setup();
    s.v.press("2", "e"); // the GUI editor returned at once
    await s.v.viewer.settled();
    s.v.press(KEYS.escape);
    expect(s.v.done).toHaveBeenCalled();
    setText(planFile(s), "# The plan\n\nSaved in the GUI after closing.\n");

    const again = reopen(s);
    again.press("2");
    expect(again.render(120).at(-2)).toContain("R read file");
    again.press("R");
    await again.viewer.settled();
    expect(derive(rig.events()).revisions.at(-1)!.markdown).toBe("# The plan\n\nSaved in the GUI after closing.");
    expect(s.sent).toHaveLength(1);
  });

  it("e does not overwrite a plan.md that the user changed: the editor gets that file, and it is read afterwards", async () => {
    const s = await setup();
    s.v.press("2", "e");
    await s.v.viewer.settled();
    setText(planFile(s), "# The plan\n\nUnsaved text.\n");

    const again = reopen(s);
    again.press("2");
    let seen = "";
    s.editors.push((file) => void (seen = readFileSync(file, "utf8")));
    again.press("e");
    await again.viewer.settled();
    expect(seen).toBe(doc("# The plan\n\nUnsaved text.\n"));
    expect(derive(rig.events()).revisions.at(-1)!.markdown).toBe("# The plan\n\nUnsaved text.");
  });

  it("an unchanged plan.md is written again with the latest revision", async () => {
    const s = await setup();
    s.v.press("2", "e");
    await s.v.viewer.settled();
    await rig.call("binder_write_plan", { markdown: planDoc("# The plan\n\nThe agent moved on.\n", SETUP_STEPS) });
    const again = reopen(s);
    again.press("2");
    let seen = "";
    s.editors.push((file) => void (seen = readFileSync(file, "utf8")));
    again.press("e");
    await again.viewer.settled();
    expect(seen).toBe(doc("# The plan\n\nThe agent moved on.\n"));
  });

  it("on no the file stays, also through closing the overlay and pressing e again", async () => {
    const s = await setup({ confirm: false });
    s.v.press("2");
    s.editors.push((file) => {
      openCall(rig.env, rig.host()).binder.append({ type: "plan", markdown: "# The plan\n\nThe agent's text.\n", steps: [{ n: 1, title: "Store and tools" }], reset: [] });
      setText(file, "# The plan\n\nMy text.\n");
    });
    s.v.press("e");
    await s.v.viewer.settled();
    expect(derive(rig.events()).revisions).toHaveLength(2);

    const again = reopen(s);
    again.press("2");
    expect(again.render(120).at(-2)).toContain("R read file");
    let seen = "";
    s.editors.push((file) => void (seen = readFileSync(file, "utf8")));
    again.press("e"); // the dialog is asked again (still no)
    await again.viewer.settled();
    expect(seen).toBe(doc("# The plan\n\nMy text.\n"));
    expect(readFileSync(planFile(s), "utf8")).toBe(doc("# The plan\n\nMy text.\n"));
    expect(s.confirm).toHaveBeenCalledTimes(2);
    expect(derive(rig.events()).revisions).toHaveLength(2);
  });
});

describe("what the agent is told, and when", () => {
  it("an agent write after the edit and before its next prompt is rejected once, then stored", async () => {
    const s = await setup();
    s.v.press("2");
    s.editors.push((file) => setText(file, "# The plan\n\nUser's version.\n"));
    s.v.press("e");
    await s.v.viewer.settled();
    expect(derive(rig.events()).revisions).toHaveLength(2);
    // the agent is still working from revision 1
    await expect(rig.call("binder_write_plan", { markdown: planDoc("# The plan\n\nAgent's version.\n", SETUP_STEPS) })).rejects.toThrow(/plan/i);
    expect(derive(rig.events()).revisions).toHaveLength(2);
    await rig.call("binder_write_plan", { markdown: planDoc("# The plan\n\nAgent's version.\n", SETUP_STEPS) });
    expect(derive(rig.events()).revisions.map((r) => r.markdown.includes("Agent's"))).toEqual([false, false, true]);
  });

  it("stores the text with clean line ends and no trailing blank lines, so the diff has only the real change", async () => {
    const s = await setup();
    s.v.press("2");
    s.editors.push((file) => setText(file, "# The plan\r\n\r\nFirst changed.\r\n\r\nSecond paragraph.\r\n\r\n\r\n"));
    s.v.press("e");
    await s.v.viewer.settled();
    expect(derive(rig.events()).revisions.at(-1)!.markdown).toBe("# The plan\n\nFirst changed.\n\nSecond paragraph.");
    const diff = s.sent[0]!.content;
    expect(diff).toMatch(/\+ *3 First changed\./);
    expect(diff).not.toMatch(/[-+] *5 Second paragraph/);
  });

  it("storedPlanText: the previous revision decides the final newline; line ends are normalized", () => {
    expect(storedPlanText("a\r\nb\n\n", "x\ny\n")).toBe("a\nb\n");
    expect(storedPlanText("a\nb\n\n", "x\ny")).toBe("a\nb");
    expect(storedPlanText("  \n", "x\n")).toBe("");
  });
});

describe("the temp folder name", () => {
  it("carries the uid when there is one", async () => {
    const s = await setup();
    const v = makeViewer(rig.storageDir, { view: "binder", rootId: rig.root.rootId }, { rows: 60, system: { run: s.run, tmpdir: s.tmp, platform: "linux", uid: process.getuid?.() } });
    v.press("1");
    goTo(v, "Check: npm test");
    v.press("e");
    expect(statSync(join(s.tmp, base)).mode & 0o777).toBe(0o700);
  });
});
