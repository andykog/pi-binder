import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findSessionFile, isInside, readSessionHeader, resolveSession, sessionIdFromFileName, sessionsDirOf } from "../src/sessions.ts";
import { childFolder, makeTempDir, writeChild, writeSession } from "./helpers.ts";

let tmp: string;
let sessionsDir: string;
let projDir: string;

beforeEach(() => {
  tmp = makeTempDir();
  sessionsDir = join(tmp, "sessions");
  projDir = join(sessionsDir, "--work-proj--");
  mkdirSync(projDir, { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const locator = () => ({ sessionsDir });

function binder(file: string) {
  const result = resolveSession(file, locator());
  if (result.kind !== "binder") throw new Error(`no binder: ${result.reason}`);
  return result;
}

describe("resolveSession", () => {
  it("a plain session is its own root", () => {
    const root = writeSession(projDir, "root-1");
    const r = binder(root.file);
    expect(r).toMatchObject({
      sessionId: "root-1",
      rootId: "root-1",
      rootFile: root.file,
      isChild: false,
      forkedFrom: null,
      parentFile: undefined,
    });
  });

  it("a subagent child in the parent's folder belongs to the parent's binder", () => {
    const root = writeSession(projDir, "root-1");
    const child = writeChild(root, "child-1");
    const r = binder(child.file);
    expect(r).toMatchObject({ sessionId: "child-1", rootId: "root-1", rootFile: root.file, isChild: true, forkedFrom: null });
    expect(r.kind === "binder" && r.parentFile).toBe(root.file);
  });

  it("a child at any depth in the parent's folder is a child", () => {
    const root = writeSession(projDir, "root-1");
    const deep = writeSession(join(childFolder(root.file), "runs", "a"), "child-deep", { parentSession: root.file });
    expect(binder(deep.file)).toMatchObject({ rootId: "root-1", isChild: true });
  });

  it("a nested child resolves through its parent chain", () => {
    const root = writeSession(projDir, "root-1");
    const child = writeChild(root, "child-1");
    const grandchild = writeChild(child, "grand-1");
    const r = binder(grandchild.file);
    expect(r).toMatchObject({ sessionId: "grand-1", rootId: "root-1", rootFile: root.file, isChild: true, forkedFrom: null });
  });

  it("a fork-context child (copied parent entries) is still a child", () => {
    const entries = [{ type: "message", id: "a1", parentId: null, timestamp: "t", message: { role: "user", content: "hi" } }];
    const root = writeSession(projDir, "root-1", { entries });
    const child = writeChild(root, "child-1", { entries });
    expect(binder(child.file)).toMatchObject({ rootId: "root-1", isChild: true });
  });

  it("/fork in the same cwd is a new root that links to the parent's binder", () => {
    const root = writeSession(projDir, "root-1");
    const fork = writeSession(projDir, "fork-1", { parentSession: root.file });
    expect(binder(fork.file)).toMatchObject({ rootId: "fork-1", rootFile: fork.file, isChild: false, forkedFrom: "root-1" });
  });

  it("a fork of a child links to the child's root", () => {
    const root = writeSession(projDir, "root-1");
    const child = writeChild(root, "child-1");
    const fork = writeSession(projDir, "fork-1", { parentSession: child.file });
    expect(binder(fork.file)).toMatchObject({ rootId: "fork-1", forkedFrom: "root-1" });
  });

  it("a child of a fork reports the fork's forked_from", () => {
    const root = writeSession(projDir, "root-1");
    const fork = writeSession(projDir, "fork-1", { parentSession: root.file });
    const child = writeChild(fork, "child-1");
    const grandchild = writeChild(child, "grand-1");
    expect(binder(child.file)).toMatchObject({ rootId: "fork-1", isChild: true, forkedFrom: "root-1" });
    expect(binder(grandchild.file)).toMatchObject({ rootId: "fork-1", isChild: true, forkedFrom: "root-1" });
  });

  it("forking one subagent child of two roots links to that child's own root", () => {
    const rootA = writeSession(projDir, "root-a");
    const rootB = writeSession(join(sessionsDir, "--other-place--"), "root-b");
    writeChild(rootA, "child-a");
    const childB = writeChild(rootB, "child-b");
    // A real child file is named `session.jsonl`, so its id only exists in the header.
    const forkOfB = writeSession(projDir, "fork-b", { parentSession: childB.file });
    expect(binder(forkOfB.file)).toMatchObject({ rootId: "fork-b", forkedFrom: "root-b" });
    // A temp copy of that child (the parent is gone from the sessions folder's view) still finds root-b.
    const copy = writeSession(join(tmp, "tmp-copies"), "child-b", { fileName: "copy-b.jsonl", parentSession: rootB.file });
    const forkOfCopy = writeSession(projDir, "fork-b2", { parentSession: copy.file });
    expect(binder(forkOfCopy.file)).toMatchObject({ forkedFrom: "root-b" });
  });

  it("a fork of a fork links to the previous fork only", () => {
    const root = writeSession(projDir, "root-1");
    const fork = writeSession(projDir, "fork-1", { parentSession: root.file });
    const fork2 = writeSession(projDir, "fork-2", { parentSession: fork.file });
    expect(binder(fork2.file)).toMatchObject({ rootId: "fork-2", forkedFrom: "fork-1" });
  });

  it("cross-cwd `pi --fork` is a new root linked to the source binder", () => {
    const root = writeSession(projDir, "root-1");
    const other = join(sessionsDir, "--other-place--");
    const fork = writeSession(other, "fork-1", { parentSession: root.file, cwd: "/other/place" });
    expect(binder(fork.file)).toMatchObject({ rootId: "fork-1", isChild: false, forkedFrom: "root-1" });
  });

  it("a fork of a temp copy of the parent finds the parent by the id in the copy's header", () => {
    const root = writeSession(projDir, "root-1");
    const copy = writeSession(join(tmp, "tmp-copies"), "root-1", { fileName: "copy-abc.jsonl" });
    const fork = writeSession(projDir, "fork-1", { parentSession: copy.file });
    expect(binder(fork.file)).toMatchObject({ rootId: "fork-1", forkedFrom: "root-1" });
    expect(root.file).not.toBe(copy.file);
  });

  it("a fork of a temp copy of a child resolves to the child's root", () => {
    const root = writeSession(projDir, "root-1");
    writeChild(root, "child-1");
    const copy = writeSession(join(tmp, "tmp-copies"), "child-1", { fileName: "copy-xyz.jsonl", parentSession: root.file });
    const fork = writeSession(projDir, "fork-1", { parentSession: copy.file });
    expect(binder(fork.file)).toMatchObject({ rootId: "fork-1", forkedFrom: "root-1" });
  });

  it("a fork whose parent file is gone but named by id still finds the parent", () => {
    writeSession(projDir, "root-1");
    const fork = writeSession(projDir, "fork-1", { parentSession: join(tmp, "gone", "2026-01-01T00-00-00-000Z_root-1.jsonl") });
    expect(binder(fork.file)).toMatchObject({ forkedFrom: "root-1" });
  });

  it("a fork whose parent cannot be found has forked_from null", () => {
    const fork = writeSession(projDir, "fork-1", { parentSession: join(tmp, "gone", "unknown.jsonl") });
    expect(binder(fork.file)).toMatchObject({ rootId: "fork-1", forkedFrom: null });
  });

  it("a child whose parent file is gone still resolves to the parent's id", () => {
    const parentFile = join(projDir, "2026-12-15T08-54-01-516Z_root-1.jsonl");
    const child = writeSession(childFolder(parentFile), "child-1", { parentSession: parentFile });
    expect(binder(child.file)).toMatchObject({ rootId: "root-1", rootFile: parentFile, isChild: true });
  });

  it("a session without a session file (--no-session) has no binder", () => {
    expect(resolveSession(undefined, locator())).toEqual({ kind: "none", reason: "no-session-file" });
    expect(resolveSession("", locator())).toEqual({ kind: "none", reason: "no-session-file" });
  });

  it("a session file that is not on disk yet resolves from the header passed in", () => {
    const root = writeSession(projDir, "root-1");
    const file = join(childFolder(root.file), "2026-12-15T09-00-00-000Z_child-1.jsonl");
    expect(resolveSession(file, locator())).toEqual({ kind: "none", reason: "no-header" });
    const r = resolveSession(file, locator(), { id: "child-1", parentSession: root.file });
    expect(r).toMatchObject({ kind: "binder", rootId: "root-1", isChild: true });
  });

  it("does not loop on a parent cycle", () => {
    const a = join(projDir, "2026-01-01T00-00-00-000Z_a.jsonl");
    const b = join(projDir, "2026-01-01T00-00-00-000Z_b.jsonl");
    writeSession(projDir, "a", { parentSession: b, fileName: "2026-01-01T00-00-00-000Z_a.jsonl" });
    writeSession(projDir, "b", { parentSession: a, fileName: "2026-01-01T00-00-00-000Z_b.jsonl" });
    expect(binder(a)).toMatchObject({ rootId: "a" });
  });
});

describe("findSessionFile", () => {
  it("finds a session by full id, including in child folders", () => {
    const root = writeSession(projDir, "0193aaaa-1111");
    const child = writeChild(root, "0193bbbb-2222");
    expect(findSessionFile("0193aaaa-1111", locator())).toEqual({ ok: true, id: "0193aaaa-1111", file: root.file });
    expect(findSessionFile("0193bbbb-2222", locator())).toEqual({ ok: true, id: "0193bbbb-2222", file: child.file });
  });

  it("finds a subagent child (`session.jsonl`) by its header id or id prefix", () => {
    const rootA = writeSession(projDir, "0193aaaa-1111");
    const rootB = writeSession(projDir, "0193bbbb-2222", { fileName: "2026-12-16T08-54-01-516Z_0193bbbb-2222.jsonl" });
    const childA = writeChild(rootA, "01a2842d-aaaa");
    const childB = writeChild(rootB, "01a2842d-bbbb");
    expect(findSessionFile("01a2842d-bbbb", locator())).toEqual({ ok: true, id: "01a2842d-bbbb", file: childB.file });
    expect(findSessionFile("01a2842d-a", locator())).toEqual({ ok: true, id: "01a2842d-aaaa", file: childA.file });
    expect(findSessionFile("session", locator())).toMatchObject({ ok: false, error: "not-found" });
  });

  it("finds a session by unique prefix", () => {
    const root = writeSession(projDir, "0193aaaa-1111");
    writeSession(projDir, "0193bbbb-2222");
    expect(findSessionFile("0193a", locator())).toEqual({ ok: true, id: "0193aaaa-1111", file: root.file });
  });

  it("reports an unknown session", () => {
    writeSession(projDir, "0193aaaa-1111");
    expect(findSessionFile("nope", locator())).toEqual({ ok: false, error: "not-found", query: "nope" });
    expect(findSessionFile("  ", locator())).toMatchObject({ ok: false, error: "not-found" });
  });

  it("reports an ambiguous prefix with the matching ids", () => {
    writeSession(projDir, "0193aaaa-1111");
    writeSession(join(sessionsDir, "--other--"), "0193abbb-2222");
    expect(findSessionFile("0193a", locator())).toEqual({
      ok: false,
      error: "ambiguous",
      query: "0193a",
      matches: ["0193aaaa-1111", "0193abbb-2222"],
    });
  });

  it("an exact id wins over longer ids that start with it", () => {
    const short = writeSession(projDir, "abc");
    writeSession(projDir, "abcdef");
    expect(findSessionFile("abc", locator())).toEqual({ ok: true, id: "abc", file: short.file });
  });

  it("returns not-found when the sessions folder does not exist", () => {
    expect(findSessionFile("x", { sessionsDir: join(tmp, "missing") })).toMatchObject({ ok: false, error: "not-found" });
  });
});

describe("readSessionHeader", () => {
  it("reads id, cwd and parentSession", () => {
    const root = writeSession(projDir, "root-1");
    const child = writeChild(root, "child-1");
    expect(readSessionHeader(child.file)).toMatchObject({ id: "child-1", cwd: "/work/proj", parentSession: root.file });
  });

  it("returns undefined for a missing file, a non-session first line and invalid JSON", () => {
    expect(readSessionHeader(join(tmp, "nope.jsonl"))).toBeUndefined();
    const a = join(tmp, "a.jsonl");
    writeFileSync(a, '{"type":"message"}\n');
    expect(readSessionHeader(a)).toBeUndefined();
    const b = join(tmp, "b.jsonl");
    writeFileSync(b, "not json\n");
    expect(readSessionHeader(b)).toBeUndefined();
  });

  it("reads a header longer than one read chunk", () => {
    const file = join(tmp, "long.jsonl");
    writeFileSync(file, `${JSON.stringify({ type: "session", id: "x", cwd: "c".repeat(40_000) })}\n`);
    expect(readSessionHeader(file)?.id).toBe("x");
  });
});

describe("isInside", () => {
  it("a folder whose name starts with .. is inside; the parent and siblings are not", () => {
    expect(isInside("/a/p", "/a/p/..cache/s.jsonl")).toBe(true);
    expect(isInside("/a/p", "/a/p/x/s.jsonl")).toBe(true);
    expect(isInside("/a/p", "/a/p")).toBe(false);
    expect(isInside("/a/p", "/a")).toBe(false);
    expect(isInside("/a/p", "/a/q/s.jsonl")).toBe(false);
  });
});

describe("sessionIdFromFileName", () => {
  it("takes the id after the timestamp", () => {
    expect(sessionIdFromFileName("/a/2026-12-15T08-54-01-516Z_01a278e8-a228.jsonl")).toBe("01a278e8-a228");
    expect(sessionIdFromFileName("/a/notes.txt")).toBeUndefined();
  });

  it("gives no id for names that are not `<timestamp>_<id>.jsonl`", () => {
    expect(sessionIdFromFileName("/a/run-0/session.jsonl")).toBeUndefined();
    expect(sessionIdFromFileName("/a/copy-abc.jsonl")).toBeUndefined();
  });
});

describe("sessionsDirOf", () => {
  const agentDir = "/home/u/.pi/agent";
  it("uses <agentDir>/sessions for Pi's default session dir", () => {
    const sm = { getSessionDir: () => "/home/u/.pi/agent/sessions/--work-proj--", getSessionFile: () => undefined };
    expect(sessionsDirOf(sm, agentDir)).toBe("/home/u/.pi/agent/sessions");
  });
  it("uses <agentDir>/sessions inside a subagent child's run folder", () => {
    const sm = {
      getSessionDir: () => "/home/u/.pi/agent/sessions/--x--/parent/run/run-0",
      getSessionFile: () => "/home/u/.pi/agent/sessions/--x--/parent/run/run-0/session.jsonl",
    };
    expect(sessionsDirOf(sm, agentDir)).toBe("/home/u/.pi/agent/sessions");
  });
  it("uses the session dir for a root in a custom session dir", () => {
    const custom = join(tmp, "pi-sessions");
    const root = writeSession(custom, "root-1");
    expect(sessionsDirOf({ getSessionDir: () => custom, getSessionFile: () => root.file }, join(tmp, "agent"))).toBe(custom);
  });
  it("uses the root's folder for a child of a root in a custom session dir", () => {
    const custom = join(tmp, "pi-sessions");
    const root = writeSession(custom, "root-1");
    const child = writeChild(root, "child-1");
    const sm = { getSessionDir: () => dirname(child.file), getSessionFile: () => child.file };
    expect(sessionsDirOf(sm, join(tmp, "agent"))).toBe(custom);
  });
  it("falls back to the session dir when there is no session file", () => {
    expect(sessionsDirOf({ getSessionDir: () => "/home/u/pi-sessions", getSessionFile: () => undefined }, agentDir)).toBe("/home/u/pi-sessions");
  });
});
