import { existsSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SeenRevisions } from "../src/plan.ts";
import { trashBinder } from "../src/store.ts";
import type { Call } from "../src/tools/context.ts";
import type { SessionLink, System } from "../src/tui/actions.ts";
import type { Run } from "../src/tui/system.ts";
import { makeTempDir } from "./helpers.ts";
import { ev, goTo, KEYS, makeViewer, sampleEvents, writeBinder } from "./tui-helpers.ts";

let dir: string;
let confirm: ReturnType<typeof vi.fn<(title: string, message: string) => Promise<boolean>>>;
let session: SessionLink;

beforeEach(() => {
  dir = makeTempDir();
  writeBinder(dir, "root-1", sampleEvents());
  writeBinder(dir, "root-2", [ev("meta", { key: "branch", value: "two-branch" })], { repo_name: "two", started_at: "2025-12-10T09:00:00.000Z" });
  writeBinder(dir, "root-3", [ev("meta", { key: "branch", value: "three-branch" })], { forked_from: "root-2", repo_name: "three", started_at: "2025-12-05T09:00:00.000Z" });
  confirm = vi.fn(async () => true);
  session = { call: () => { throw new Error("no session"); }, send: () => {}, confirm, piEditor: () => undefined };
});

/** By default the fake OS trash program "works" but leaves the folder: the binder goes to `.trash`. */
const list = (options: { session?: SessionLink | undefined; system?: Partial<System> } = { session }) =>
  makeViewer(dir, { view: "list" }, { rows: 30, currentRootId: "root-1", ...(options.session ? { session: options.session } : {}), ...(options.system ? { system: options.system } : {}) });
const footer = (v: ReturnType<typeof list>) => v.render(120).at(-2)!;
const binders = () => readdirSync(dir).filter((n) => n !== ".trash").sort();

describe("removing binders from the list", () => {
  it("x moves the selected binder to the OS trash after a yes", async () => {
    const osTrash = makeTempDir();
    const runs: string[][] = [];
    const run: Run = (command, args) => {
      runs.push([command, ...args]);
      renameSync(args[1]!, join(osTrash, "moved"));
      return { status: 0 };
    };
    const v = list({ session, system: { run, platform: "linux" } });
    goTo(v, "two-branch");
    v.press("x");
    await v.viewer.settled();
    expect(runs).toEqual([["gio", "trash", join(dir, "root-2")]]);
    expect(binders()).toEqual(["root-1", "root-3"]);
    expect(existsSync(join(dir, ".trash"))).toBe(false);
    expect(existsSync(join(osTrash, "moved", "events.jsonl"))).toBe(true);
    expect(v.text()).toContain("Moved 1 binder to the trash.");
  });

  it("without an OS trash, x moves the binder to the storage dir's .trash, naming it and the binders that link to it", async () => {
    const v = list();
    goTo(v, "two-branch");
    expect(footer(v)).toContain("x trash");
    expect(footer(v)).not.toContain("X"); // delete for good works, but is not offered
    v.press("x");
    await v.viewer.settled();
    expect(confirm).toHaveBeenCalledWith("Move binders to the trash", `Move this binder to the trash?\n\n• 2025-12-10 · two · two-branch · (untitled)\n\n1 other binder links to it.`);
    expect(binders()).toEqual(["root-1", "root-3"]);
    expect(existsSync(join(dir, ".trash", "root-2", "events.jsonl"))).toBe(true);
    expect(v.text()).not.toContain("two-branch");
    expect(v.text(300)).toContain(`Moved 1 binder to ${join(dir, ".trash")}.`);
  });

  it("Space selects and unselects binders in place, x acts on the selected ones, X deletes them for good", async () => {
    const v = list();
    goTo(v, "two-branch");
    expect(footer(v)).toContain("Space select");
    v.press(KEYS.space);
    expect(v.selected()).toContain("two-branch"); // the selected row stays
    expect(footer(v)).toContain("Space unselect");
    v.press(KEYS.space);
    expect(v.text()).not.toContain("✓");
    v.press(KEYS.space, KEYS.down, KEYS.space);
    expect(v.text()).toContain("✓ 2025-12-10");
    expect(v.text()).toContain("✓ 2025-12-05");
    expect(footer(v)).toContain("x trash 2");
    expect(footer(v)).toContain("Esc unselect all");
    v.press("X");
    await v.viewer.settled();
    expect(confirm.mock.calls[0]![0]).toBe("Delete binders");
    expect(confirm.mock.calls[0]![1]).toMatch(/^Delete these 2 binders for good\? This can't be undone\./);
    expect(binders()).toEqual(["root-1"]);
    expect(existsSync(join(dir, ".trash"))).toBe(false);
    expect(v.text()).toContain("Deleted 2 binders.");
  });

  it("a no keeps the binders and their selection; Esc unselects all before it closes", async () => {
    confirm.mockResolvedValue(false);
    const v = list();
    goTo(v, "two-branch");
    v.press(KEYS.space, "x");
    await v.viewer.settled();
    expect(binders()).toEqual(["root-1", "root-2", "root-3"]);
    expect(v.text()).toContain("✓ 2025-12-10");
    v.press(KEYS.escape);
    expect(v.text()).not.toContain("✓");
    expect(v.done).not.toHaveBeenCalled();
  });

  it("the current session's binder can be removed too, after a second dialog that warns the next write starts a new one", async () => {
    const v = list();
    goTo(v, "● ");
    expect(footer(v)).toContain("x trash");
    v.press("x");
    await v.viewer.settled();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[0]![1]).not.toContain("running session");
    expect(confirm.mock.calls[1]).toEqual(["Remove the current session's binder", expect.stringContaining("the agent's next write starts over with an empty binder")]);
    expect(binders()).toEqual(["root-2", "root-3"]);
  });

  it("with other binders selected, the first dialog marks the current one, and a no in the second removes none of them", async () => {
    confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const v = list();
    goTo(v, "● ");
    v.press(KEYS.space, KEYS.down, KEYS.space, "x");
    await v.viewer.settled();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[0]![1].split("\n").filter((l) => l.endsWith("(current session)"))).toHaveLength(1);
    expect(confirm.mock.calls[1]![1]).toContain("No keeps all 2 binders.");
    expect(binders()).toEqual(["root-1", "root-2", "root-3"]);
  });

  it("another binder gets one dialog only", async () => {
    const v = list();
    goTo(v, "two-branch");
    v.press("x");
    await v.viewer.settled();
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("no session has seen a plan revision of the removed current binder any more", async () => {
    const seen = new SeenRevisions();
    seen.set("s1", 3);
    const linked = { ...session, call: () => ({ env: { seen } }) as unknown as Call };
    const v = list({ session: linked });
    goTo(v, "● ");
    v.press("x");
    await v.viewer.settled();
    expect(seen.get("s1")).toBeUndefined();
  });

  it("removing another binder leaves what the sessions have seen", async () => {
    const seen = new SeenRevisions();
    seen.set("s1", 3);
    const linked = { ...session, call: () => ({ env: { seen } }) as unknown as Call };
    const v = list({ session: linked });
    goTo(v, "two-branch");
    v.press("x");
    await v.viewer.settled();
    expect(seen.get("s1")).toBe(3);
  });

  it("without a Pi session nothing is removed", async () => {
    const v = list({ session: undefined });
    goTo(v, "two-branch");
    v.press("x");
    await v.viewer.settled();
    expect(v.text()).toContain("Removing a binder needs a Pi session to confirm it.");
    expect(binders()).toEqual(["root-1", "root-2", "root-3"]);
  });

  it("the binder you came from is forgotten when it is removed: Esc closes", async () => {
    const v = makeViewer(dir, { view: "binder", rootId: "root-2" }, { rows: 30, currentRootId: "root-1", session });
    v.press("l");
    goTo(v, "two-branch");
    v.press("x");
    await v.viewer.settled();
    v.press(KEYS.escape);
    expect(v.done).toHaveBeenCalledTimes(1);
  });

  it("a binder trashed twice keeps both copies", () => {
    trashBinder(dir, "root-2");
    writeBinder(dir, "root-2", [ev("note", { title: "again" })]);
    trashBinder(dir, "root-2");
    const trashed = readdirSync(join(dir, ".trash"));
    expect(trashed).toHaveLength(2);
    expect(trashed).toContain("root-2");
    expect(trashed.find((n) => n !== "root-2")).toMatch(/^root-2-\d+$/);
  });
});
