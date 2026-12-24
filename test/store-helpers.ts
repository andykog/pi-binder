import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionBinder } from "../src/sessions.ts";
import type { GitProbe } from "../src/store.ts";
import { writeSession } from "./helpers.ts";

/** A Pi session: it has files. */
export type BoundSession = Extract<SessionBinder, { kind: "binder" }> & { sessionFile: string; rootFile: string };

/** A root session with a real file in `<tmp>/sessions`. */
export function makeRoot(tmp: string, id = "root-session-1"): BoundSession {
  const folder = join(tmp, "sessions", "--proj--");
  mkdirSync(folder, { recursive: true });
  const file = writeSession(folder, id, { cwd: join(tmp, "repo") }).file;
  return { kind: "binder", sessionId: id, sessionFile: file, parentFile: undefined, rootId: id, rootFile: file, isChild: false, forkedFrom: null };
}

/** A child of `root`: same binder, its own session id. */
export function makeChild(root: BoundSession, id: string): BoundSession {
  return { ...root, sessionId: id, sessionFile: `${root.sessionFile.replace(/\.jsonl$/, "")}/run-${id}/session.jsonl`, parentFile: root.sessionFile, isChild: true };
}

/** Fake git: no repo, nothing tracked. Override what a test needs. */
export function fakeGit(overrides: Partial<GitProbe> = {}): GitProbe {
  return {
    headAndBranch: () => ({}),
    dirty: () => undefined,
    repoInfo: () => ({ remote: null, toplevel: null }),
    isTracked: () => false,
    ...overrides,
  };
}

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** A repo with one commit on `main`. */
export function makeRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  sh(dir, "init", "-q", "-b", "main", ".");
  writeFileSync(join(dir, "tracked.txt"), "tracked\n");
  sh(dir, "add", "tracked.txt");
  sh(dir, "commit", "-q", "-m", "first");
  return dir;
}
