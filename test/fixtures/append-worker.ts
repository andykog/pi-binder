// Child process for the concurrency test: appends `count` events to a binder, some with 100 KB of text.
import { openBinder } from "../../src/store.ts";

const [storageDir, rootId, worker, countArg] = process.argv.slice(2) as [string, string, string, string];
const count = Number(countArg);
const rootFile = `/tmp/${rootId}.jsonl`;
const sessionId = `worker-${worker}`;
const binder = openBinder(
  { kind: "binder", sessionId, sessionFile: rootFile, parentFile: undefined, rootId, rootFile, isChild: false, forkedFrom: null },
  {
    storageDir,
    cwd: "/tmp",
    git: { headAndBranch: () => ({}), dirty: () => undefined, repoInfo: () => ({ remote: null, toplevel: null }), isTracked: () => false },
  },
);
const big = "x".repeat(100 * 1024);
for (let seq = 0; seq < count; seq++) {
  binder.append({ type: "note", title: `w${worker} #${seq}`, worker, seq, body: seq % 100 === 7 ? big : "short" });
}
