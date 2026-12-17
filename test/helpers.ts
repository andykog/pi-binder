import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export function makeTempDir(prefix = "pi-binder-test-"): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export interface FixtureSession {
  id: string;
  file: string;
}

/** Writes a session file with a header and optional extra entries. */
export function writeSession(
  folder: string,
  id: string,
  options: { parentSession?: string; cwd?: string; fileName?: string; entries?: object[] } = {},
): FixtureSession {
  const file = join(folder, options.fileName ?? `2026-12-15T08-54-01-516Z_${id}.jsonl`);
  mkdirSync(dirname(file), { recursive: true });
  const header: Record<string, unknown> = {
    type: "session",
    version: 3,
    id,
    timestamp: "2026-12-15T08:54:01.516Z",
    cwd: options.cwd ?? "/work/proj",
  };
  if (options.parentSession) header.parentSession = options.parentSession;
  const lines = [header, ...(options.entries ?? [])].map((line) => JSON.stringify(line));
  writeFileSync(file, `${lines.join("\n")}\n`);
  return { id, file };
}

/** The folder where children of a session file are stored. */
export function childFolder(file: string): string {
  return file.replace(/\.jsonl$/, "");
}

/** Writes a subagent child the way pi-subagents stores it: `<parent without .jsonl>/<runId>/run-0/session.jsonl`. */
export function writeChild(
  parent: FixtureSession,
  id: string,
  options: { runId?: string; entries?: object[] } = {},
): FixtureSession {
  const folder = join(childFolder(parent.file), options.runId ?? `run-${id}`, "run-0");
  return writeSession(folder, id, { parentSession: parent.file, fileName: "session.jsonl", ...(options.entries ? { entries: options.entries } : {}) });
}
