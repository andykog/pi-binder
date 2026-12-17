import { join } from "node:path";
import type { BinderEvent } from "../src/store.ts";
import { makeTempDir, writeChild, writeSession } from "./helpers.ts";
import type { FixtureSession } from "./helpers.ts";
import { at, ev, writeBinder } from "./tui-helpers.ts";

/** Session entries as Pi writes them (version 3). `time` is `HH:MM` on 2025-12-16. */
const stamp = (time: string): string => `2025-12-16T${time}:00.000Z`;

export const userEntry = (id: string, parentId: string | null, time: string, text: string): object => ({ type: "message", id, parentId, timestamp: stamp(time), message: { role: "user", content: [{ type: "text", text }] } });

export interface Call {
  name: string;
  arguments: Record<string, unknown>;
}

export const assistantEntry = (id: string, parentId: string | null, time: string, text: string, calls: Call[] = []): object => ({
  type: "message",
  id,
  parentId,
  timestamp: stamp(time),
  message: {
    role: "assistant",
    content: [...(text ? [{ type: "text", text }] : []), ...calls.map((c, i) => ({ type: "toolCall", id: `${id}-${i}`, name: c.name, arguments: c.arguments }))],
  },
});

export const resultEntry = (id: string, parentId: string, time: string, text: string): object => ({ type: "message", id, parentId, timestamp: stamp(time), message: { role: "toolResult", toolCallId: "x", toolName: "bash", content: [{ type: "text", text }] } });

/** What pi-subagents delivers to a running child for `subagent({action: "steer"})` or a follow-up (`formatSteerMessage`). */
export const wrapSteer = (message: string, mode: "steer" | "follow_up" = "steer"): string =>
  `${mode === "follow_up" ? "Queued follow-up" : "Mid-run steering"} from the parent orchestrator:\n\n${message}\n\nIncorporate this guidance at the next safe point. Do not restart the task unless the guidance explicitly asks you to.`;

export const jsonl = (lines: object[]): string => lines.map((l) => `${JSON.stringify(l)}\n`).join("");

// The root session: u1, a1, a2 on the way; u2, a3, a4 on a branch that /tree left; u3, a5, a6, a7 on the active path.
export const u1 = userEntry("u1", null, "09:00", "Please add a lock to the manifest");
export const a1 = assistantEntry("a1", "u1", "09:01", "Looking at the store", [{ name: "read", arguments: { path: "src/store.ts" } }]);
export const a2 = assistantEntry("a2", "a1", "09:05", "", [{ name: "binder_add_records", arguments: { records: [] } }]);
export const u2 = userEntry("u2", "a2", "09:10", "use Pi's helpers instead");
export const a3 = assistantEntry("a3", "u2", "09:11", "OK, using the helpers", [{ name: "bash", arguments: { command: "npm test" } }]);
export const a4 = assistantEntry("a4", "a3", "09:12", "", [{ name: "binder_add_records", arguments: {} }]);
export const u3 = userEntry("u3", "a2", "09:20", "actually try jsdiff\nand keep the old output");
export const a5 = assistantEntry("a5", "u3", "09:21", "jsdiff it is", [{ name: "bash", arguments: { command: "npm i diff" } }]);
export const a6 = assistantEntry("a6", "a5", "09:25", "", [{ name: "binder_add_records", arguments: {} }]);
export const a7 = assistantEntry("a7", "a6", "09:41", "", [{ name: "subagent", arguments: { action: "steer", id: "run-1", message: "also check the tests" } }]);
export const rootEntries = [u1, a1, a2, u2, a3, a4, u3, a5, a6, a7];

// A child with a delegated task, a steer that the parent sent (a7) and one that nobody sent.
export const childEntries = [
  userEntry("c1", null, "09:30", "Review the diff in src/store.ts"),
  assistantEntry("ca1", "c1", "09:31", "reading the diff", [{ name: "read", arguments: { path: "src/store.ts" } }]),
  userEntry("c2", "ca1", "09:40", wrapSteer("also check the tests")),
  assistantEntry("ca2", "c2", "09:41", "checking the tests", [{ name: "bash", arguments: { command: "npm test" } }]),
  userEntry("c3", "ca2", "09:48", "stop after one finding"),
  assistantEntry("ca3", "c3", "09:49", "stopping"),
];

// A fork-context child: it starts with copies of the parent's first entries (same ids), then its own task.
export const forkChildEntries = [u1, a1, userEntry("fc1", "a1", "10:00", "Summarize the plan"), assistantEntry("fca1", "fc1", "10:01", "the summary")];

// A child whose first user message is an image with no text, then a reply: it has no message or event of its own to hang under.
export const imageChildEntries = [
  { type: "message", id: "im1", parentId: null, timestamp: stamp("09:45"), message: { role: "user", content: [{ type: "image", data: "AAAA", mimeType: "image/png" }] } },
  assistantEntry("ima1", "im1", "09:46", "an image reply"),
];

export interface World {
  tmp: string;
  storage: string;
  sessions: string;
  root: FixtureSession;
  child: FixtureSession;
  forkChild: FixtureSession;
  events: BinderEvent[];
  /** The events by name. */
  e: Record<"record" | "offBranch" | "cites" | "child" | "ghost", BinderEvent>;
}

const GHOST_FILE = "/nonexistent/sessions/ghost.jsonl";

/** A binder `root-1` with its session files: see the entries above. */
export function makeWorld(): World {
  const tmp = makeTempDir();
  const storage = join(tmp, "binders");
  const sessions = join(tmp, "sessions", "--work-proj--");
  const root = writeSession(sessions, "root-1", { entries: rootEntries });
  const child = writeChild(root, "child-aaa1", { entries: childEntries });
  const forkChild = writeChild(root, "child-bbb2", { entries: forkChildEntries });
  const sub = { kind: "agent", name: "subagent:aaa1" };
  const record = ev("decision", { ...at("09:05"), title: "Use a lock file", entry: "a2" });
  const offBranch = ev("deviation", { ...at("09:12"), title: "Pi's helpers instead of jsdiff", body: "Planned jsdiff.", entry: "a4" });
  const cites = ev("note", { ...at("09:25"), title: "jsdiff it is", entry: "a6", cites: ["session:root-1#a5", "session:ghost-gh01#zz", "session:root-1#nothing"] });
  const childEvent = ev("finding", { ...at("09:35"), title: "Race in manifest create", session: "child-aaa1", entry: "ca1", author: sub, recorded_by: { name: "subagent:aaa1", model: null } });
  const ghost = ev("note", { ...at("09:50"), title: "From a session that is gone", session: "ghost-gh01", entry: "zz", author: { kind: "agent", name: "subagent:gh01" }, recorded_by: { name: "subagent:gh01", model: null } });
  const events = [
    ev("meta", { key: "session", value: root.file, parent: null }),
    record,
    offBranch,
    cites,
    ev("meta", { key: "session", value: child.file, parent: root.file, session: "child-aaa1" }),
    childEvent,
    ev("meta", { key: "session", value: GHOST_FILE, parent: root.file, session: "ghost-gh01" }),
    ghost,
  ];
  writeBinder(storage, "root-1", events, { root_session_file: root.file });
  return { tmp, storage, sessions, root, child, forkChild, events, e: { record, offBranch, cites, child: childEvent, ghost } };
}
