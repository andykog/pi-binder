import { appendFileSync, chmodSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { activePath, buildSessionIndex, fileStamp, readSessionFile, readSessionStamped } from "../src/session-read.ts";
import type { SessionIndex } from "../src/session-read.ts";
import { readManifest, readEvents } from "../src/store.ts";
import { assistantEntry, imageChildEntries, jsonl, makeWorld, rootEntries, userEntry, wrapSteer } from "./session-fixtures.ts";
import { writeChild } from "./helpers.ts";
import type { World } from "./session-fixtures.ts";
import { ev } from "./tui-helpers.ts";

let w: World;
let index: SessionIndex;
beforeEach(() => {
  w = makeWorld();
  index = buildSessionIndex({ rootId: "root-1", manifest: readManifest(`${w.storage}/root-1`), events: readEvents(`${w.storage}/root-1`) });
});
afterEach(() => rmSync(w.tmp, { recursive: true, force: true }));

const summary = () => index.messages.map((m) => [m.id, m.kind, m.session.name, m.sender?.name]);

describe("session files", () => {
  it("the active path runs from the last entry written up to the root, so a branch that /tree left is off it", () => {
    const file = readSessionFile(w.root.file)!;
    expect(activePath(file).map((e) => e.id)).toEqual(["u1", "a1", "a2", "u3", "a5", "a6", "a7"]);
  });

  it("reads a file that grew from where it stopped, and leaves a partial last line for later", () => {
    const first = readSessionFile(w.root.file)!;
    const line = JSON.stringify(userEntry("u4", "a7", "11:00", "one more"));
    appendFileSync(w.root.file, `${line.slice(0, 20)}`);
    expect(readSessionFile(w.root.file)!.entries).toHaveLength(first.entries.length);
    appendFileSync(w.root.file, `${line.slice(20)}\n`);
    const grown = readSessionFile(w.root.file)!;
    expect(grown.entries.at(-1)).toMatchObject({ id: "u4", text: "one more" });
    expect(grown.entries).toHaveLength(rootEntries.length + 1);
    // A file that shrank is read again from the start.
    writeFileSync(w.root.file, jsonl([{ type: "session", id: "root-1" }, userEntry("only", null, "09:00", "x")]));
    expect(readSessionFile(w.root.file)!.entries.map((e) => e.id)).toEqual(["only"]);
  });

  it("reads a file that was rewritten in place from the start, even when it is as long as before", () => {
    const before = readSessionFile(w.root.file)!;
    expect(before.entries).toHaveLength(rootEntries.length);
    const rewritten = [{ type: "session", id: "root-1" }, ...rootEntries.map((e, i) => ({ ...e, id: `n${i}`, parentId: i === 0 ? null : `n${i - 1}` })), userEntry("n99", "n9", "12:00", "x".repeat(300))];
    writeFileSync(w.root.file, jsonl(rewritten));
    const after = readSessionFile(w.root.file)!;
    expect(after.entries.map((e) => e.id)).toEqual([...rootEntries.map((_, i) => `n${i}`), "n99"]);
  });

  it("reads a file in chunks, with a line that crosses a chunk boundary", () => {
    const lines = Array.from({ length: 70 }, (_, i) => userEntry(`big${i}`, i === 0 ? null : `big${i - 1}`, "09:00", `${i} ${"y".repeat(300_000)}`));
    writeFileSync(w.root.file, jsonl([{ type: "session", id: "root-1" }, ...lines]));
    const file = readSessionFile(w.root.file)!;
    expect(file.entries).toHaveLength(70);
    expect(file.entries.every((e, i) => e.text!.startsWith(`${i} y`) && e.text!.length === 300_002 + String(i).length - 1)).toBe(true);
  });

  it.skipIf(process.getuid?.() === 0)("does not try again to read a file that failed, until it changes", () => {
    // A file that was not read before: a cached one is returned without opening it.
    const file = `${w.sessions}/unreadable.jsonl`;
    writeFileSync(file, jsonl([{ type: "session", id: "u-1" }, userEntry("x1", null, "09:00", "hello")]));
    chmodSync(file, 0o000);
    try {
      expect(readSessionStamped(file).data).toBeUndefined();
      // Readable again, same stamp: the failure is remembered.
      chmodSync(file, 0o644);
      expect(readSessionStamped(file).data).toBeUndefined();
      appendFileSync(file, jsonl([assistantEntry("x2", "x1", "09:50", "more")]));
      expect(readSessionStamped(file).data?.entries.at(-1)?.id).toBe("x2");
    } finally {
      chmodSync(file, 0o644);
    }
  });

  it("a missing file reads as undefined", () => {
    expect(readSessionFile("/nonexistent/x.jsonl")).toBeUndefined();
  });
});

describe("sessions of a binder", () => {
  it("finds the root, the child that wrote, the child that did not (by its folder) and a missing one", () => {
    expect(index.sessions.map((s) => [s.id, s.name, s.data !== undefined])).toEqual([
      ["root-1", "main", true],
      ["child-aaa1", "subagent:aaa1", true],
      ["child-bbb2", "subagent:bbb2", true],
      ["ghost-gh01", "subagent:gh01", false],
    ]);
    expect(index.missing.map((s) => s.id)).toEqual(["ghost-gh01"]);
  });
});

describe("session names", () => {
  it("is the latest session_info name, else main or subagent:<short-id>; the root is the one with isRoot", () => {
    appendFileSync(w.child.file, jsonl([{ type: "session_info", id: "i1", parentId: "ca3", timestamp: "2025-12-16T09:50:00.000Z", name: "worker: Review" }, { type: "session_info", id: "i2", parentId: "i1", timestamp: "2025-12-16T09:51:00.000Z", name: " worker: Review the store " }]));
    appendFileSync(w.root.file, jsonl([{ type: "session_info", id: "i3", parentId: "a7", timestamp: "2025-12-16T09:50:00.000Z", name: "Binder work" }]));
    const named = buildSessionIndex({ rootId: "root-1", manifest: readManifest(`${w.storage}/root-1`), events: readEvents(`${w.storage}/root-1`) });
    expect(named.sessions.map((s) => [s.id, s.name])).toEqual([
      ["root-1", "Binder work"],
      ["child-aaa1", "worker: Review the store"],
      ["child-bbb2", "subagent:bbb2"],
      ["ghost-gh01", "subagent:gh01"],
    ]);
    expect(named.messageById.get("c1")!.sender).toBe(named.sessions[0]);
    expect(named.messageById.get("c1")!.sender!.isRoot).toBe(true);
  });
});

describe("user messages", () => {
  it("the root's active path is human; a child's first message is its parent's task; later ones are steers", () => {
    expect(summary()).toEqual([
      ["u1", "user", "main", undefined],
      ["u3", "user", "main", undefined],
      ["c1", "task", "subagent:aaa1", "main"],
      ["c2", "steer", "subagent:aaa1", "main"],
      ["c3", "unknown", "subagent:aaa1", undefined],
      ["fc1", "task", "subagent:bbb2", "main"],
    ]);
  });

  it("leaves out a message on a branch that /tree left", () => {
    expect(index.messageById.has("u2")).toBe(false);
  });

  it("drops entries that a fork-context child copied from its parent", () => {
    expect(index.messages.filter((m) => m.text.startsWith("Please add a lock"))).toHaveLength(1);
    expect(index.messageById.get("fc1")!.kind).toBe("task");
  });

  it("a steer needs the parent's steer call with the same text; another text is from an unknown sender", () => {
    expect(index.messageById.get("c2")!.kind).toBe("steer");
    expect(index.messageById.get("c3")!.kind).toBe("unknown");
    expect(index.messageById.get("c3")!.sender).toBeUndefined();
  });

  it("unwraps what pi-subagents adds to a steer or a follow-up, and keeps a message that is not wrapped", () => {
    expect(index.messageById.get("c2")).toMatchObject({ kind: "steer", text: "also check the tests" });
    const lines = [userEntry("w1", null, "11:00", "the task"), userEntry("w2", "w1", "11:01", wrapSteer("  keep going\nwith the tests  ", "follow_up")), userEntry("w3", "w2", "11:02", "Mid-run steering from the parent orchestrator: no blank line")];
    writeChild({ id: "root-1", file: w.root.file }, "child-ddd4", { entries: lines });
    const more = buildSessionIndex({ rootId: "root-1", manifest: readManifest(`${w.storage}/root-1`), events: readEvents(`${w.storage}/root-1`) });
    expect(more.messageById.get("w2")).toMatchObject({ kind: "unknown", text: "keep going\nwith the tests" });
    expect(more.messageById.get("w3")!.text).toBe("Mid-run steering from the parent orchestrator: no blank line");
  });

  it("an entry is a copy only when its id and its time match", () => {
    // Same id as the root's u3, another time: a message of its own.
    writeChild({ id: "root-1", file: w.root.file }, "child-eee5", { entries: [userEntry("u3", null, "12:00", "a task that shares an id")] });
    const more = buildSessionIndex({ rootId: "root-1", manifest: readManifest(`${w.storage}/root-1`), events: readEvents(`${w.storage}/root-1`) });
    expect(more.messages.filter((m) => m.id === "u3").map((m) => [m.session.id, m.kind])).toEqual([
      ["root-1", "user"],
      ["child-eee5", "task"],
    ]);
  });

  it("drops what a /fork copied from its parent file", () => {
    // A fork root whose file starts with the parent's entries.
    const forkFile = `${w.sessions}/fork.jsonl`;
    writeFileSync(forkFile, jsonl([{ type: "session", version: 3, id: "fork-1", timestamp: "2025-12-16T11:00:00.000Z", parentSession: w.root.file }, ...rootEntries, userEntry("f1", "a7", "11:05", "new in the fork")]));
    const forked = buildSessionIndex({ rootId: "fork-1", manifest: undefined, events: [ev("meta", { key: "session", value: forkFile, session: "fork-1", parent: w.root.file })] });
    expect(forked.messages.map((m) => m.id)).toEqual(["f1"]);
  });
});

describe("prompted by", () => {
  it("is the nearest human message before the event's entry", () => {
    expect(index.promptedBy(w.e.record)?.id).toBe("u1");
    expect(index.promptedBy(w.e.cites)?.id).toBe("u3");
  });

  it("is none when the nearest message is a child's task", () => {
    expect(index.promptedBy(w.e.child)).toBeUndefined();
  });

  it("is none when the message is not on the active path, when the entry is unknown and when the file is missing", () => {
    expect(index.promptedBy(w.e.offBranch)).toBeUndefined();
    expect(index.promptedBy(ev("note", { entry: "nothing" }))).toBeUndefined();
    expect(index.promptedBy(w.e.ghost)).toBeUndefined();
    expect(index.promptedBy(ev("note", {}))).toBeUndefined();
  });
});

describe("off-branch", () => {
  it("marks an event whose entry is in the file but not on the active path", () => {
    expect(index.offBranch(w.e.offBranch)).toBe(true);
    expect(index.offBranch(w.e.record)).toBe(false);
    expect(index.offBranch(w.e.cites)).toBe(false);
  });

  it("does not guess: no entry, an entry that is not in the file and a missing file are not off-branch", () => {
    expect(index.offBranch(ev("note", {}))).toBe(false);
    expect(index.offBranch(ev("note", { entry: "nothing" }))).toBe(false);
    expect(index.offBranch(w.e.ghost)).toBe(false);
  });
});

describe("telemetry", () => {
  type Anchor = Parameters<ReturnType<SessionIndex["telemetry"]>["get"]>[0];
  const names = (groups: ReturnType<SessionIndex["telemetry"]>, anchor: Anchor) => (groups.get(anchor) ?? []).map((g) => [g.session.name, g.items.map((i) => i.title)]);
  const message = (id: string) => index.messageById.get(id)!;

  it("puts an assistant message and its tool calls under the event before it in the same session, without the binder's own calls", () => {
    const groups = index.telemetry(w.events);
    // a2 is the record's call; a1 comes before it, under the first user message.
    expect(names(groups, message("u1"))).toEqual([["main", ["Looking at the store", "read src/store.ts"]]]);
    expect(names(groups, w.e.record)).toEqual([]);
  });

  it("puts an item under a user message that comes after the last event before it, not under that earlier event", () => {
    const groups = index.telemetry(w.events);
    // u3 (09:20) is after the record (a2) and before a5, so a5 and its bash call go under u3.
    expect(names(groups, message("u3"))).toEqual([["main", ["jsdiff it is", "bash npm i diff"]]]);
    // a7 comes after the note's entry (a6), which is after u3: it stays under the note.
    expect(names(groups, w.e.cites)).toEqual([["main", ["subagent also check the tests"]]]);
  });

  it("groups a child's telemetry by session, under its own task or steer message, or its own event", () => {
    const groups = index.telemetry(w.events);
    expect(names(groups, message("c1"))).toEqual([["subagent:aaa1", ["reading the diff", "read src/store.ts"]]]);
    expect(names(groups, message("c2"))).toEqual([["subagent:aaa1", ["checking the tests", "bash npm test"]]]);
    expect(names(groups, message("c3"))).toEqual([["subagent:aaa1", ["stopping"]]]);
  });

  it("leaves out items on a branch that /tree left, and entries a child copied", () => {
    const all = [...index.telemetry(w.events).values()].flat().flatMap((g) => g.items.map((i) => i.title));
    expect(all).not.toContain("OK, using the helpers");
    // The fork-context child's own entries are there (under its task); its copy of a1 is not.
    expect(names(index.telemetry(w.events), message("fc1"))).toEqual([["subagent:bbb2", ["the summary"]]]);
    expect(all.filter((t) => t === "Looking at the store")).toHaveLength(1);
  });

  it("puts an item of a session with no message or event of its own under the latest event of any session not newer", () => {
    writeChild(w.root, "child-ccc3", { entries: imageChildEntries });
    const idx = buildSessionIndex({ rootId: "root-1", manifest: readManifest(`${w.storage}/root-1`), events: readEvents(`${w.storage}/root-1`) });
    const groups = idx.telemetry(w.events);
    // 09:46 is after the child's finding (09:35) and before the ghost's note (09:50).
    expect((groups.get(w.e.child) ?? []).map((g) => [g.session.name, g.items.map((i) => i.title)])).toContainEqual(["subagent:ccc3", ["an image reply"]]);
    expect([...groups.get(w.e.ghost) ?? []].some((g) => g.session.name === "subagent:ccc3")).toBe(false);
  });

  it("places the items that a cite can go to, and not an off-branch one or a binder call", () => {
    const keys = index.placed(w.events);
    expect(keys.has("tele:root-1#a5")).toBe(true);
    expect(keys.has("tele:root-1#a3")).toBe(false);
    expect(keys.has("tele:root-1#a6")).toBe(false);
    expect(index.placed(w.events)).toBe(keys);
  });

  it("the first item of an entry is what `session:<id>#<entry>` points at", () => {
    const items = [...index.telemetry(w.events).values()].flat().flatMap((g) => g.items);
    expect(items.find((i) => i.key === "tele:root-1#a5")).toMatchObject({ kind: "assistant", title: "jsdiff it is" });
    expect(items.find((i) => i.key === "tele:root-1#a5:1")).toMatchObject({ kind: "tool", title: "bash npm i diff" });
  });
});

describe("changes", () => {
  it("the stamp of a session is the one its data was read at", () => {
    expect(index.sessions.map((s) => s.stamp)).toEqual(index.sessions.map((s) => fileStamp(s.file)));
  });

  it("notices a child session that was created in the root's child folder", () => {
    expect(index.changed()).toBe(false);
    writeChild({ id: "root-1", file: w.root.file }, "child-fff6", { runId: "run-later", entries: [userEntry("l1", null, "12:30", "later")] });
    expect(index.changed()).toBe(true);
  });

  it("notices a session file that was written", () => {
    expect(index.changed()).toBe(false);
    appendFileSync(w.root.file, jsonl([assistantEntry("a8", "a7", "09:50", "more")]));
    expect(index.changed()).toBe(true);
  });
});
