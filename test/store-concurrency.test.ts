import { execFile } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readEvents, readManifest } from "../src/store.ts";
import { makeTempDir } from "./helpers.ts";

const run = promisify(execFile);
const worker = fileURLToPath(new URL("./fixtures/append-worker.ts", import.meta.url));

let tmp: string;
beforeEach(() => {
  tmp = makeTempDir();
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("concurrent appends", () => {
  it("N processes append 1000 events each, some of 100 KB: every non-blank line parses, no duplicate ids", async () => {
    const processes = 5;
    const perProcess = 1000;
    const rootId = "concurrent-root";
    await Promise.all(
      Array.from({ length: processes }, (_, i) =>
        run(process.execPath, ["--experimental-strip-types", "--no-warnings", worker, tmp, rootId, String(i), String(perProcess)], { maxBuffer: 1 << 24 }),
      ),
    );
    const dir = join(tmp, rootId);
    const lines = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n");
    expect(lines.at(-1)).toBe("");
    lines.pop();
    // Writers can race on the newline check before each append and leave a blank line; readers skip it.
    const parsed = lines.filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>); // throws on a torn line
    const notes = parsed.filter((e) => e.type === "note");
    const metas = parsed.filter((e) => e.type === "meta");
    expect(notes).toHaveLength(processes * perProcess);
    expect(metas).toHaveLength(processes); // one session event per process
    expect(new Set(parsed.map((e) => e.id)).size).toBe(parsed.length);
    expect(notes.filter((e) => String(e.body).length === 100 * 1024)).toHaveLength(processes * 10);
    // Each process's own events stay in order.
    for (let w = 0; w < processes; w++) {
      const seqs = notes.filter((e) => e.worker === String(w)).map((e) => e.seq as number);
      expect(seqs).toEqual(Array.from({ length: perProcess }, (_, i) => i));
    }
    expect(readEvents(dir)).toHaveLength(parsed.length);
    // All processes raced to create the manifest: one valid one.
    expect(readManifest(dir)).toMatchObject({ schema: 1, root_session_id: rootId });
  }, 120_000);
});
