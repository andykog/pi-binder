import { appendFileSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BinderError,
  MAX_EVENT_BYTES,
  describeArtifactMove,
  idKind,
  kindOfType,
  newId,
  openBinder,
  readEvents,
  ulid,
} from "../src/store.ts";
import type { BinderOptions } from "../src/store.ts";
import { makeTempDir } from "./helpers.ts";
import { fakeGit, makeChild, makeRepo, makeRoot, sh } from "./store-helpers.ts";
import type { BoundSession } from "./store-helpers.ts";

let tmp: string;
let storageDir: string;
let root: BoundSession;

beforeEach(() => {
  tmp = makeTempDir();
  storageDir = join(tmp, "binder");
  root = makeRoot(tmp);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function open(options: Partial<BinderOptions> = {}, session: BoundSession = root) {
  return openBinder(session, { storageDir, cwd: join(tmp, "work"), git: fakeGit(), ...options });
}

describe("ids", () => {
  it("ulid: 26 Crockford characters, unique, time first", () => {
    const a = ulid(1_800_000_000_000);
    const b = ulid(1_800_000_000_001);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(a < b).toBe(true);
    expect(new Set(Array.from({ length: 1000 }, () => ulid())).size).toBe(1000);
  });
  it("prefixes by kind, and tells the kind back", () => {
    const kinds = ["plan", "finding", "verification", "record", "update", "meta"] as const;
    const prefixes = ["pln_", "fnd_", "ver_", "rec_", "upd_", "met_"];
    kinds.forEach((kind, i) => {
      const id = newId(kind);
      expect(id.startsWith(prefixes[i]!)).toBe(true);
      expect(idKind(id)).toBe(kind);
    });
    expect(idKind("01JABC")).toBeUndefined();
    expect(idKind("fnd")).toBeUndefined();
  });
  it("event types map to id kinds", () => {
    expect(kindOfType("decision")).toBe("record");
    expect(kindOfType("deviation")).toBe("record");
    expect(kindOfType("update")).toBe("update");
    expect(kindOfType("nonsense")).toBeUndefined();
    expect(kindOfType("toString")).toBeUndefined();
  });
});

describe("binder folder and manifest", () => {
  it("a binder removed while open is gone, and the next write starts a new one", () => {
    const binder = open();
    binder.append({ type: "note", title: "one" });
    rmSync(binder.dir, { recursive: true });
    expect(binder.exists()).toBe(false);
    expect(binder.events()).toEqual([]);
    binder.append({ type: "note", title: "two" });
    expect(binder.exists()).toBe(true);
    expect(binder.events().filter((e) => e.type === "note").map((e) => (e as { title?: string }).title)).toEqual(["two"]);
  });

  it("creates nothing until the first write", () => {
    const binder = open();
    expect(binder.exists()).toBe(false);
    expect(binder.manifest()).toBeUndefined();
    expect(binder.events()).toEqual([]);
    expect(existsSync(binder.dir)).toBe(false);
  });

  it("the first write creates the folder (0700) and the manifest with the spec's fields", () => {
    const binder = open({ git: fakeGit({ repoInfo: () => ({ remote: "git@github.com:ak/pi-binder.git", toplevel: "/x/pi-binder" }) }) });
    binder.append({ type: "note", title: "hi" });
    expect(binder.dir).toBe(join(storageDir, root.rootId));
    expect(statSync(binder.dir).mode & 0o777).toBe(0o700);
    expect(binder.exists()).toBe(true);
    const manifest = JSON.parse(readFileSync(join(binder.dir, "manifest.json"), "utf8"));
    expect(manifest).toEqual({
      schema: 1,
      root_session_id: root.rootId,
      root_session_file: root.rootFile,
      cwd: join(tmp, "repo"), // the root session's cwd, from its header
      repo_name: "pi-binder",
      repo_remote: "git@github.com:ak/pi-binder.git",
      started_at: "2026-12-15T08:54:01.516Z",
      forked_from: null,
    });
    expect(Object.keys(manifest)).toEqual(["schema", "root_session_id", "root_session_file", "cwd", "repo_name", "repo_remote", "started_at", "forked_from"]);
  });

  it("repo_name is the folder name without a remote, and forked_from is recorded", () => {
    const forked = { ...root, forkedFrom: "parent-root" };
    const binder = open({ git: fakeGit({ repoInfo: () => ({ remote: null, toplevel: "/x/my-folder" }) }) }, forked);
    binder.append({ type: "note", title: "hi" });
    expect(binder.manifest()).toMatchObject({ repo_name: "my-folder", repo_remote: null, forked_from: "parent-root" });
  });

  it("repo name from an https remote", () => {
    const binder = open({ git: fakeGit({ repoInfo: () => ({ remote: "https://github.com/ak/pi-binder.git/", toplevel: null }) }) });
    binder.append({ type: "note", title: "hi" });
    expect(binder.manifest()?.repo_name).toBe("pi-binder");
  });

  it("two creates: the loser reads the winner's manifest and does not overwrite it", () => {
    const winner = open();
    const loser = open({
      // The winner creates the manifest while the loser is between its check and its own create.
      git: fakeGit({
        repoInfo: () => {
          winner.append({ type: "note", title: "from the winner" });
          return { remote: "loser-remote", toplevel: "/x/loser" };
        },
      }),
    });
    loser.append({ type: "note", title: "from the loser" });
    const manifest = JSON.parse(readFileSync(join(winner.dir, "manifest.json"), "utf8"));
    expect(manifest.repo_remote).toBeNull();
    expect(loser.manifest()).toEqual(manifest);
    expect(readEvents(winner.dir).filter((e) => e.type === "note")).toHaveLength(2);
  });

  it("a manifest that stays empty is an error, not a hang", () => {
    const binder = open();
    mkdirSync(binder.dir, { recursive: true });
    writeFileSync(join(binder.dir, "manifest.json"), "");
    expect(() => binder.append({ type: "note", title: "n" })).toThrow(BinderError);
    expect(() => binder.append({ type: "note", title: "n" })).toThrow(/manifest\.json exists but cannot be read/);
    expect(readEvents(binder.dir)).toEqual([]);
  });

  it("no session file: no binder, with an error the tools can show", () => {
    expect(() => openBinder({ kind: "none", reason: "no-session-file" }, { storageDir, cwd: tmp })).toThrow(BinderError);
    expect(() => openBinder({ kind: "none", reason: "no-session-file" }, { storageDir, cwd: tmp })).toThrow(/--no-session/);
  });
});

describe("events: common fields", () => {
  it("fills id, ts, session, entry, recorded_by and the default author", () => {
    const binder = open({ writer: () => ({ entry: "leaf-1", model: "anthropic/claude-x" }), now: () => new Date("2026-12-15T10:00:00.000Z") });
    const { event } = binder.append({ type: "finding", title: "T", severity: "P1" });
    expect(event).toMatchObject({
      type: "finding",
      ts: "2026-12-15T10:00:00.000Z",
      session: root.sessionId,
      entry: "leaf-1",
      recorded_by: { name: "main", model: "anthropic/claude-x" },
      author: { kind: "agent", name: "main" },
      title: "T",
      severity: "P1",
    });
    expect(event.id).toMatch(/^fnd_[0-9A-Z]{26}$/);
    expect(event).not.toHaveProperty("head");
    expect(event).not.toHaveProperty("dirty");
    expect(binder.events().at(-1)).toEqual(event);
  });

  it("recorded_by name: Pi session name, else main for a root and subagent:<short-id> for a child", () => {
    const named = open({ writer: () => ({ name: "Plan review" }) });
    expect(named.append({ type: "note", title: "n" }).event.recorded_by.name).toBe("Plan review");
    const child = open({}, makeChild(root, "0195a1b2-c3d4-7e5f-8a9b-0123456789ab"));
    const { event } = child.append({ type: "note", title: "n" });
    expect(event.recorded_by.name).toBe("subagent:89ab");
    expect(event.author).toEqual({ kind: "agent", name: "subagent:89ab" });
  });

  it("author: a human without a name is User; others are kept; the store's fields cannot be overridden", () => {
    const binder = open();
    const human = binder.append({ type: "note", title: "n", author: { kind: "human" } }).event;
    expect(human.author).toEqual({ kind: "human", name: "User" });
    expect(binder.append({ type: "note", title: "n", author: { kind: "human", name: " " } }).event.author).toEqual({ kind: "human", name: "User" });
    expect(binder.append({ type: "note", title: "n", author: { kind: "human", name: "alice" } }).event.author).toEqual({ kind: "human", name: "alice" });
    expect(binder.append({ type: "note", title: "n", author: { kind: "bot", name: "ci" } }).event.author).toEqual({ kind: "bot", name: "ci" });
    expect(binder.append({ type: "note", title: "n", author: { kind: "agent", name: "reviewer" } }).event.author).toEqual({ kind: "agent", name: "reviewer" });
    const forged = binder.append({ type: "note", title: "n", id: "fnd_forged", session: "other", head: "deadbeef" }).event;
    expect(forged.id).toMatch(/^rec_/);
    expect(forged.session).toBe(root.sessionId);
    expect(forged).not.toHaveProperty("head");
  });

  it("rejects an unknown type before writing anything", () => {
    const binder = open();
    expect(() => binder.append({ type: "bogus" })).toThrow(/unknown event type/);
    expect(binder.exists()).toBe(false);
  });

  it("appendMany writes in order and returns one result per input", () => {
    const binder = open();
    const results = binder.appendMany([
      { type: "finding", title: "a" },
      { type: "verification", title: "b", result: "pass" },
      { type: "decision", title: "c" },
    ]);
    expect(results.map((r) => r.event.id.slice(0, 4))).toEqual(["fnd_", "ver_", "rec_"]);
    expect(binder.events().filter((e) => e.type !== "meta").map((e) => e.title)).toEqual(["a", "b", "c"]);
    expect(binder.appendMany([])).toEqual([]);
  });

  it("appendMany is all or none: a too large event stops the whole batch", () => {
    const binder = open();
    binder.append({ type: "note", title: "first" });
    const before = readFileSync(join(binder.dir, "events.jsonl"), "utf8");
    expect(() => binder.appendMany([{ type: "note", title: "ok" }, { type: "note", body: "x".repeat(MAX_EVENT_BYTES) }])).toThrow(BinderError);
    expect(readFileSync(join(binder.dir, "events.jsonl"), "utf8")).toBe(before);
  });
});

describe("events: size limit", () => {
  it("rejects a line over 1 MB and tells the agent to attach an artifact; creates nothing", () => {
    const binder = open();
    expect(() => binder.append({ type: "note", body: "x".repeat(MAX_EVENT_BYTES + 1) })).toThrow(/artifact/);
    expect(existsSync(binder.dir)).toBe(false);
  });
  it("accepts 100 KB", () => {
    const binder = open();
    binder.append({ type: "note", body: "x".repeat(100 * 1024) });
    expect(binder.events().at(-1)!.body).toHaveLength(100 * 1024);
  });
});

describe("meta events the store appends", () => {
  const metas = (binder: ReturnType<typeof open>, key: string) => binder.events().filter((e) => e.type === "meta" && e.key === key);

  it("session membership: once per session, on its first write, with its file and its parent", () => {
    const binder = open();
    binder.append({ type: "note", title: "1" });
    binder.append({ type: "note", title: "2" });
    const [member] = metas(binder, "session");
    expect(metas(binder, "session")).toHaveLength(1);
    expect(member).toMatchObject({ session: root.sessionId, value: root.sessionFile, parent: null });
    expect(member!.id).toMatch(/^met_/);

    const child = makeChild(root, "child-1");
    const childBinder = open({}, child);
    childBinder.append({ type: "note", title: "from child" });
    childBinder.append({ type: "note", title: "again" });
    const sessions = metas(childBinder, "session");
    expect(sessions).toHaveLength(2);
    expect(sessions[1]).toMatchObject({ session: "child-1", value: child.sessionFile, parent: root.sessionFile });
  });

  it("a fresh instance of a session that wrote before does not repeat it", () => {
    open().append({ type: "note", title: "1" });
    const again = open();
    again.append({ type: "note", title: "2" });
    expect(metas(again, "session")).toHaveLength(1);
  });

  it("the membership event comes before the event itself", () => {
    const binder = open();
    binder.append({ type: "note", title: "1" });
    expect(binder.events().map((e) => e.type)).toEqual(["meta", "note"]);
  });

  it("branch: appended when it differs from the last recorded one", () => {
    let branch: string | undefined = "main";
    const binder = open({ git: fakeGit({ headAndBranch: () => ({ head: "a".repeat(40), ...(branch ? { branch } : { detached: true }) }) }) });
    binder.append({ type: "note", title: "1" });
    binder.append({ type: "note", title: "2" });
    expect(metas(binder, "branch").map((e) => e.value)).toEqual(["main"]);
    branch = "feat/x";
    binder.append({ type: "note", title: "3" });
    branch = undefined;
    binder.append({ type: "note", title: "4" });
    binder.append({ type: "note", title: "5" });
    expect(metas(binder, "branch").map((e) => e.value)).toEqual(["main", "feat/x", "(detached)"]);
    // A new instance starts from what the file says.
    const next = open({ git: fakeGit({ headAndBranch: () => ({ head: "a".repeat(40), detached: true }) }) });
    next.append({ type: "note", title: "6" });
    expect(metas(next, "branch")).toHaveLength(3);
  });

  it("branch: a write by another session counts, so a return to the first branch is recorded", () => {
    const at = (branch: string) => fakeGit({ headAndBranch: () => ({ head: "a".repeat(40), branch }) });
    const a = open({ git: at("main") });
    a.append({ type: "note", title: "A on main" });
    const child = open({ git: at("feat/x") }, makeChild(root, "child-1"));
    child.append({ type: "note", title: "child on feat/x" });
    // A, the same instance, writes on main again: the file's last branch is feat/x, so main is recorded again.
    a.append({ type: "note", title: "A on main again" });
    expect(metas(a, "branch").map((e) => e.value)).toEqual(["main", "feat/x", "main"]);
    // Nothing is added while the branch stays.
    a.append({ type: "note", title: "A once more" });
    expect(metas(a, "branch")).toHaveLength(3);
  });

  it("no branch event outside a repo", () => {
    const binder = open();
    binder.append({ type: "note", title: "1" });
    expect(metas(binder, "branch")).toHaveLength(0);
  });
});

describe("head and dirty (real git)", () => {
  let repo: string;
  beforeEach(() => {
    repo = makeRepo(join(tmp, "work-repo"));
  });
  const write = (cwd: string, options: Partial<BinderOptions> = {}) => {
    const binder = openBinder(root, { storageDir, cwd, ...options });
    return { binder, event: binder.append({ type: "note", title: "n" }).event };
  };

  it("head is set in a repo, and dirty is left out when clean", () => {
    const { event, binder } = write(repo);
    expect(event.head).toBe(sh(repo, "rev-parse", "HEAD"));
    expect(event).not.toHaveProperty("dirty");
    expect(binder.events().find((e) => e.type === "meta" && e.key === "branch")?.value).toBe("main");
    expect(binder.manifest()).toMatchObject({ repo_name: "work-repo", repo_remote: null });
  });

  it("repo name and remote come from origin", () => {
    sh(repo, "remote", "add", "origin", "git@github.com:ak/some-repo.git");
    const { binder } = write(repo);
    expect(binder.manifest()).toMatchObject({ repo_name: "some-repo", repo_remote: "git@github.com:ak/some-repo.git" });
  });

  it("dirty with an uncommitted change", () => {
    writeFileSync(join(repo, "tracked.txt"), "changed\n");
    expect(write(repo).event.dirty).toBe(true);
  });

  it("dirty with an untracked file", () => {
    writeFileSync(join(repo, "new.txt"), "new\n");
    expect(write(repo).event.dirty).toBe(true);
  });

  it("dirty is omitted when git takes longer than the timeout (injected)", () => {
    writeFileSync(join(repo, "tracked.txt"), "changed\n");
    const { event } = write(repo, { dirtyTimeoutMs: 1 });
    expect(event.head).toBe(sh(repo, "rev-parse", "HEAD"));
    expect(event).not.toHaveProperty("dirty");
  });

  it("dirty is omitted when the probe says unknown", () => {
    const { event } = write(repo, { git: fakeGit({ headAndBranch: () => ({ head: "b".repeat(40), branch: "main" }), dirty: () => undefined }) });
    expect(event).not.toHaveProperty("dirty");
  });

  it("head follows new commits and differs from older ones", () => {
    const first = sh(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "tracked.txt"), "v2\n");
    sh(repo, "commit", "-q", "-am", "second");
    const { event } = write(repo);
    expect(event.head).toBe(sh(repo, "rev-parse", "HEAD"));
    expect(event.head).not.toBe(first);
  });

  it("works in a worktree", () => {
    const tree = join(tmp, "tree");
    sh(repo, "worktree", "add", "-q", "-b", "side", tree);
    const { event, binder } = write(tree);
    expect(event.head).toBe(sh(tree, "rev-parse", "HEAD"));
    expect(binder.events().find((e) => e.type === "meta" && e.key === "branch")?.value).toBe("side");
    writeFileSync(join(tree, "scratch.txt"), "x");
    expect(write(tree).event.dirty).toBe(true);
  });

  it("works with a detached HEAD", () => {
    const head = sh(repo, "rev-parse", "HEAD");
    sh(repo, "checkout", "-q", "--detach");
    const { event, binder } = write(repo);
    expect(event.head).toBe(head);
    expect(binder.events().find((e) => e.type === "meta" && e.key === "branch")?.value).toBe("(detached)");
  });

  it("no head and no dirty outside a repo", () => {
    const plain = join(tmp, "plain");
    mkdirSync(plain);
    writeFileSync(join(plain, "file.txt"), "x");
    const { event, binder } = write(plain);
    expect(event).not.toHaveProperty("head");
    expect(event).not.toHaveProperty("dirty");
    expect(binder.manifest()).toMatchObject({ repo_name: "plain", repo_remote: null });
  });

  it("a repo without commits has no head", () => {
    const empty = join(tmp, "empty-repo");
    mkdirSync(empty);
    sh(empty, "init", "-q", "-b", "main", ".");
    const { event } = write(empty);
    expect(event).not.toHaveProperty("head");
  });
});

describe("reading", () => {
  it("skips a truncated last line, and the next write is not lost with it", () => {
    const binder = open();
    binder.append({ type: "note", title: "one" });
    const file = join(binder.dir, "events.jsonl");
    appendFileSync(file, '{"id":"rec_PARTIAL","type":"note","title":"cut off');
    expect(binder.events().map((e) => e.title)).toEqual([undefined, "one"]);
    binder.append({ type: "note", title: "two" });
    expect(binder.events().map((e) => e.title)).toEqual([undefined, "one", "two"]);
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line !== "" && !line.includes("PARTIAL")) expect(() => JSON.parse(line)).not.toThrow();
    }
  });

  it("skips garbage and non-event lines, keeps file order", () => {
    const binder = open();
    binder.append({ type: "note", title: "one" });
    const file = join(binder.dir, "events.jsonl");
    appendFileSync(file, `not json\n\n[1,2]\n"str"\n{"no":"id"}\n{"id":"rec_B","type":"note","title":"b"}\n{"id":"rec_A","type":"note","title":"a"}\n`);
    expect(binder.events().slice(1).map((e) => e.id)).toEqual([expect.stringMatching(/^rec_/), "rec_B", "rec_A"]);
  });

  it("caches by modification time and size", () => {
    const binder = open();
    binder.append({ type: "note", title: "one" });
    const first = binder.events();
    expect(binder.events()).toBe(first);
    binder.append({ type: "note", title: "two" });
    expect(binder.events()).not.toBe(first);
    expect(binder.events()).toHaveLength(first.length + 1);
  });

  it("an empty file and a missing folder read as no events", () => {
    const binder = open();
    mkdirSync(binder.dir, { recursive: true });
    writeFileSync(join(binder.dir, "events.jsonl"), "");
    expect(binder.events()).toEqual([]);
    expect(readEvents(join(tmp, "nowhere"))).toEqual([]);
  });
});

describe("artifacts", () => {
  let work: string;
  beforeEach(() => {
    work = join(tmp, "work");
    mkdirSync(work, { recursive: true });
  });
  const shot = (name = "tui.png", content = "png-bytes") => {
    const file = join(work, name);
    writeFileSync(file, content);
    return file;
  };
  const artifactsOf = (binder: ReturnType<typeof open>) => readdirSync(join(binder.dir, "artifacts"));

  it("move: renames into artifacts/<sha256-12>-<basename>, stores {path, caption, size}, returns the move", () => {
    const file = shot();
    const binder = open();
    const { event, moves } = binder.append({ type: "verification", title: "t", result: "pass", artifacts: [{ path: "tui.png", caption: "TUI" }] });
    const name = artifactsOf(binder)[0]!;
    expect(name).toMatch(/^[0-9a-f]{12}-tui\.png$/);
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(join(binder.dir, "artifacts", name), "utf8")).toBe("png-bytes");
    expect(statSync(join(binder.dir, "artifacts")).mode & 0o777).toBe(0o700);
    expect(event.artifacts).toEqual([{ path: `artifacts/${name}`, caption: "TUI", size: 9 }]);
    expect(binder.artifactPath(event.artifacts![0]!)).toBe(join(binder.dir, "artifacts", name));
    expect(moves).toEqual([{ from: "tui.png", to: join(binder.dir, "artifacts", name), mode: "move" }]);
    expect(describeArtifactMove(moves[0]!)).toBe(`tui.png moved to ${join(binder.dir, "artifacts", name)} (binder record: read it, keep it unchanged)`);
    expect(binder.events().at(-1)).toEqual(event);
  });

  it("no caption: the field is left out", () => {
    shot();
    const { event } = open().append({ type: "note", title: "n", artifacts: [{ path: join(work, "tui.png") }] });
    expect(event.artifacts![0]).not.toHaveProperty("caption");
  });

  it("move across volumes (EXDEV): copy, then delete the original", () => {
    const file = shot();
    const calls: string[] = [];
    const binder = open({
      rename: (from) => {
        calls.push(from);
        throw Object.assign(new Error("cross-device link not permitted"), { code: "EXDEV" });
      },
    });
    const { event } = binder.append({ type: "note", title: "n", artifacts: [{ path: file }] });
    expect(calls).toEqual([file]);
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(binder.artifactPath(event.artifacts![0]!), "utf8")).toBe("png-bytes");
    expect(artifactsOf(binder)).toHaveLength(1); // no leftover .part file
  });

  it("another rename error is not swallowed, and the file stays", () => {
    const file = shot();
    const binder = open({
      rename: () => {
        throw Object.assign(new Error("nope"), { code: "EACCES" });
      },
    });
    expect(() => binder.append({ type: "note", title: "n", artifacts: [{ path: file }] })).toThrow("nope");
    expect(existsSync(file)).toBe(true);
  });

  it("a file tracked by git is an error that asks for an untracked copy; nothing moves or is written", () => {
    const repo = makeRepo(join(tmp, "repo2"));
    const binder = openBinder(root, { storageDir, cwd: repo });
    let error: unknown;
    try {
      binder.append({ type: "note", title: "n", artifacts: [{ path: "tracked.txt" }] });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(BinderError);
    expect((error as Error).message).toMatch(/tracked by git/);
    expect((error as Error).message).toMatch(/untracked copy.*\/tmp/);
    expect(existsSync(join(repo, "tracked.txt"))).toBe(true);
    expect(existsSync(binder.dir)).toBe(false);
  });

  it("an untracked file inside a repo moves", () => {
    const repo = makeRepo(join(tmp, "repo2"));
    writeFileSync(join(repo, "shot.png"), "img");
    const binder = openBinder(root, { storageDir, cwd: repo });
    binder.append({ type: "note", title: "n", artifacts: [{ path: "shot.png" }] });
    expect(existsSync(join(repo, "shot.png"))).toBe(false);
    expect(artifactsOf(binder)).toHaveLength(1);
  });

  it("copy mode: the file stays, and a tracked file is fine", () => {
    const repo = makeRepo(join(tmp, "repo2"));
    const binder = openBinder(root, { storageDir, cwd: repo, artifacts: "copy" });
    const { event, moves } = binder.append({ type: "note", title: "n", artifacts: [{ path: "tracked.txt", caption: "c" }] });
    expect(existsSync(join(repo, "tracked.txt"))).toBe(true);
    expect(readFileSync(binder.artifactPath(event.artifacts![0]!), "utf8")).toBe("tracked\n");
    expect(moves[0]!.mode).toBe("copy");
    expect(describeArtifactMove(moves[0]!)).toMatch(/^tracked\.txt copied to /);
  });

  it("name collision: the same file again reuses the stored one; the original is still taken in move mode", () => {
    const binder = open();
    const first = binder.append({ type: "note", title: "1", artifacts: [{ path: shot() }] }).event.artifacts![0]!;
    const again = shot(); // same name, same content
    const second = binder.append({ type: "note", title: "2", artifacts: [{ path: again }] }).event.artifacts![0]!;
    expect(second.path).toBe(first.path);
    expect(existsSync(again)).toBe(false);
    expect(artifactsOf(binder)).toHaveLength(1);
  });

  it("name collision: a hard link to the stored artifact is not unlinked in move mode", () => {
    const binder = open();
    const first = binder.append({ type: "note", title: "1", artifacts: [{ path: shot() }] }).event.artifacts![0]!;
    const stored = join(binder.dir, first.path);
    const dir = makeTempDir();
    const link = join(dir, basename(stored).replace(/^[0-9a-f]+-/, ""));
    linkSync(stored, link);
    binder.append({ type: "note", title: "2", artifacts: [{ path: link }] });
    expect(existsSync(stored)).toBe(true);
  });

  it("name collision: the same file listed twice in one call", () => {
    const file = shot();
    const binder = open();
    const { event } = binder.append({ type: "note", title: "n", artifacts: [{ path: file, caption: "a" }, { path: file, caption: "b" }] });
    expect(event.artifacts!.map((a) => a.path)).toEqual([event.artifacts![0]!.path, event.artifacts![0]!.path]);
    expect(artifactsOf(binder)).toHaveLength(1);
  });

  it("an artifact already in this binder is referred to, not moved or copied again", () => {
    const binder = open();
    const first = binder.append({ type: "note", title: "1", artifacts: [{ path: shot() }] }).event.artifacts![0]!;
    const stored = binder.artifactPath(first);
    const { event, moves } = binder.append({ type: "verification", title: "2", result: "pass", artifacts: [{ path: stored, caption: "again" }] });
    expect(event.artifacts).toEqual([{ path: first.path, caption: "again", size: 9 }]);
    expect(moves).toEqual([]);
    expect(artifactsOf(binder)).toEqual([basename(first.path)]);
    expect(readFileSync(stored, "utf8")).toBe("png-bytes");
    // A relative path to it works the same, in copy mode too.
    const copying = open({ artifacts: "copy", cwd: binder.dir });
    const rel = copying.append({ type: "note", title: "3", artifacts: [{ path: first.path }] });
    expect(rel.event.artifacts![0]!.path).toBe(first.path);
    expect(artifactsOf(binder)).toHaveLength(1);
  });

  it("a file inside another binder folder, or the binder's own events file, is rejected with a hint to pass a copy", () => {
    const other = open({}, makeRoot(tmp, "other-root"));
    const stored = other.artifactPath(other.append({ type: "note", title: "o", artifacts: [{ path: shot() }] }).event.artifacts![0]!);
    const binder = open();
    binder.append({ type: "note", title: "1" });
    expect(() => binder.append({ type: "note", title: "n", artifacts: [{ path: stored }] })).toThrow(/another binder.*pass a copy/);
    expect(existsSync(stored)).toBe(true);
    expect(() => binder.append({ type: "note", title: "n", artifacts: [{ path: join(binder.dir, "events.jsonl") }] })).toThrow(/pass a copy/);
    expect(binder.events().filter((e) => e.type === "note")).toHaveLength(1);
  });

  it("a symlink is resolved: the target is hashed, checked and moved, and the name is the target's", () => {
    const target = shot("run3.png", "target-bytes");
    const link = join(work, "latest.png");
    symlinkSync(target, link);
    const binder = open();
    const { event } = binder.append({ type: "note", title: "n", artifacts: [{ path: "latest.png" }] });
    expect(event.artifacts![0]!.path).toMatch(/^artifacts\/[0-9a-f]{12}-run3\.png$/);
    expect(readFileSync(binder.artifactPath(event.artifacts![0]!), "utf8")).toBe("target-bytes");
    expect(existsSync(target)).toBe(false);
    expect(artifactsOf(binder)).toHaveLength(1);
    expect(lstatSync(binder.artifactPath(event.artifacts![0]!)).isSymbolicLink()).toBe(false);
  });

  it("a symlink to a tracked file is caught by the git check", () => {
    const repo = makeRepo(join(tmp, "repo2"));
    symlinkSync(join(repo, "tracked.txt"), join(repo, "link.txt"));
    const binder = openBinder(root, { storageDir, cwd: repo });
    expect(() => binder.append({ type: "note", title: "n", artifacts: [{ path: "link.txt" }] })).toThrow(/tracked by git/);
    expect(existsSync(join(repo, "tracked.txt"))).toBe(true);
  });

  it("same basename, different content: separate files", () => {
    const binder = open();
    const a = binder.append({ type: "note", title: "1", artifacts: [{ path: shot("log.txt", "one") }] }).event.artifacts![0]!;
    const b = binder.append({ type: "note", title: "2", artifacts: [{ path: shot("log.txt", "two") }] }).event.artifacts![0]!;
    expect(a.path).not.toBe(b.path);
    expect(artifactsOf(binder)).toHaveLength(2);
  });

  it("missing file and directory are errors that name the path; nothing is written", () => {
    const binder = open();
    expect(() => binder.append({ type: "note", title: "n", artifacts: [{ path: "nope.png" }] })).toThrow(/nope\.png not found/);
    expect(() => binder.append({ type: "note", title: "n", artifacts: [{ path: work }] })).toThrow(/not a file/);
    expect(existsSync(binder.dir)).toBe(false);
  });

  it("a bad artifact in a batch stops the batch before anything moves", () => {
    const file = shot();
    const binder = open();
    expect(() =>
      binder.appendMany([
        { type: "note", title: "ok", artifacts: [{ path: file }] },
        { type: "note", title: "bad", artifacts: [{ path: "missing.png" }] },
      ]),
    ).toThrow(/missing\.png/);
    expect(existsSync(file)).toBe(true);
  });

  it("an event over the size limit does not move its artifacts", () => {
    const file = shot();
    const binder = open();
    expect(() => binder.append({ type: "note", body: "x".repeat(MAX_EVENT_BYTES), artifacts: [{ path: file }] })).toThrow(/1 MB/);
    expect(existsSync(file)).toBe(true);
  });
});
