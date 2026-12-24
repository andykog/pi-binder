import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { KeymapLayer } from "@opencode/plugin/tui/context";
import { RGBA } from "@opentui/core";
import { testRender, useRenderer } from "@opentui/solid";
import { resolveOpencodeSession } from "../../src/opencode/session.ts";
import { Viewer } from "../../src/opencode/viewer.tsx";
import type { ViewerProps } from "../../src/opencode/viewer.tsx";
import { deriveCached } from "../../src/derive.ts";
import type { BinderEvent } from "../../src/store.ts";
import { bindCall, newToolEnv } from "../../src/tools/context.ts";
import type { ToolEnv } from "../../src/tools/context.ts";
import { resetPendingPlans } from "../../src/view/actions.ts";
import { makeTempDir } from "../helpers.ts";
import { fakeGit } from "../store-helpers.ts";

const color = RGBA.fromInts(200, 200, 200);
/** Any path into the theme is a color. */
const theme: any = new Proxy(color, { get: (target, key) => (key in target ? Reflect.get(target, key) : theme) });

let dir: string;
let env: ToolEnv;
let setup: Awaited<ReturnType<typeof testRender>>;
let layers: (() => KeymapLayer)[];
let closed: number;
let answer: boolean;
let asked: string[];
let edit: (file: string) => void;
let ran: string[];

let n = 0;
const ev = (type: string, more: Record<string, unknown> = {}): BinderEvent =>
  ({ id: `x_${String(++n).padStart(4, "0")}`, type, ts: `2026-12-15T09:${String(n % 60).padStart(2, "0")}:00Z`, session: "ses_1", recorded_by: { name: "main", model: null }, author: { kind: "agent", name: "main" }, ...more }) as BinderEvent;
const plan = (more: Record<string, unknown> = {}) => ev("plan", { markdown: "# Goal\n\nWhy.", steps: [{ n: 1, title: "Store" }, { n: 2, title: "Viewer" }], reset: [], ...more });

const append = (id: string, ...events: BinderEvent[]) => appendFileSync(join(dir, id, "events.jsonl"), events.map((e) => `${JSON.stringify(e)}\n`).join(""));
function write(id: string, events: BinderEvent[]) {
  mkdirSync(join(dir, id), { recursive: true });
  writeFileSync(join(dir, id, "manifest.json"), JSON.stringify({ schema: 1, root_session_id: id, host: "opencode", cwd: dir, repo_name: "repo", repo_remote: null, started_at: "2026-12-15T09:00:00Z", forked_from: null }));
  append(id, ...events);
}

const settle = async () => {
  await new Promise((r) => setTimeout(r, 30));
  await setup.flush();
};
const frame = () => setup.captureCharFrame();
const selected = () => frame().split("\n").find((l) => l.includes("▌"))?.replace(/[▌▸▾]/g, "").trim() ?? "";
/** Runs what the key is bound to, in the layers that are on. */
async function press(...keys: string[]) {
  for (const key of keys) {
    const on = layers.map((l) => l()).filter((l) => (typeof l.enabled === "function" ? l.enabled() : (l.enabled ?? true)));
    const command = on.flatMap((l) => l.commands ?? []).find((c) => typeof c.bind === "string" && c.bind.split(",").includes(key));
    if (!command) throw new Error(`nothing on ${key}`);
    await command.run();
    await settle();
  }
}

async function open(options: { height?: number; width?: number } = {}) {
  const width = options.width ?? 90;
  const session = { id: "ses_1", location: { directory: dir }, time: { created: 0 } };
  const binder = await resolveOpencodeSession(session, async () => session);
  layers = [];
  const make = (renderer: ViewerProps["context"]["renderer"]): ViewerProps => ({
    context: {
      theme,
      renderer,
      keymap: { layer: (factory: () => KeymapLayer) => void layers.push(factory) } as never,
      ui: { dialog: { confirm: async ({ message }) => (asked.push(message), answer) } },
    },
    panel: { width, focus: () => {}, close: () => void closed++, toggleFullscreen: () => {} },
    env,
    openCall: async () => bindCall(env, env.config().config, { binder, cwd: dir, sessionsDir: join(dir, "none"), writer: () => ({}) }),
    system: {
      tmpdir: dir,
      env: { EDITOR: "ed" },
      platform: "linux",
      write: () => {},
      run: (command) => {
        ran.push(command);
        const file = /'([^']+)'$/.exec(command)?.[1];
        if (file) edit(file);
        return { status: 0 } as never;
      },
    },
    timeZone: "UTC",
    watchMs: 10,
  });
  setup = await testRender(() => {
    const renderer = useRenderer();
    // The test renderer has no terminal to give away.
    renderer.suspend = async () => {};
    renderer.resume = async () => {};
    return <Viewer {...make(renderer)} />;
  }, { width, height: options.height ?? 24 });
  await settle();
}

beforeEach(() => {
  dir = makeTempDir();
  n = 0;
  closed = 0;
  answer = true;
  asked = [];
  ran = [];
  edit = () => {};
  resetPendingPlans();
  env = {
    ...newToolEnv(),
    git: fakeGit(),
    config: () => ({ config: { editor: undefined, enable: "always", openItemsNudge: false, footerStatus: true, storageDir: dir, artifacts: "move", shortcut: false, opencodeShortcut: false, defaultTab: "timeline" } }),
  };
});
afterEach(() => setup?.renderer.destroy());

test("opens the session's binder on the newest entry, and goes through the tabs", async () => {
  write("ses_1", [plan(), ev("finding", { title: "Bug", body: "Look **here**", severity: "P1", step: 1 })]);
  await open();
  expect(frame()).toContain("pi-binder · Goal");
  expect(selected()).toStartWith("⚑ Finding: Bug");
  await press("2");
  expect(frame()).toContain("Why.");
  await press("tab");
  expect(selected()).toContain("1 Store");
  await press("shift+tab", "shift+tab", "shift+tab");
  expect(frame()).toContain("No artifacts.");
});

test("opens a row, follows its link, and goes back out", async () => {
  write("ses_1", [plan(), ev("finding", { title: "Bug", body: "Look **here**", step: 2 })]);
  await open();
  await press("return");
  expect(frame()).toContain("Look here");
  await press("down");
  expect(selected()).toBe("→ step 2 Viewer");
  await press("return");
  expect(selected()).toStartWith("○ 2 Viewer");
  expect(frame()).toContain("Finding: Bug"); // its history is open
  await press("escape");
  expect(closed).toBe(1);
});

test("without a binder shows the list; the search finds a binder", async () => {
  write("ses_2", [plan({ markdown: "# Other work" })]);
  await open();
  expect(frame()).toContain("This session has no binder yet.");
  await press("return");
  expect(frame()).toContain("pi-binder · Other work");
  await press("l", "escape");
  expect(frame()).toContain("pi-binder · Other work");
  await press("l", "/");
  await setup.mockInput.typeText("nothing");
  await settle();
  expect(frame()).toContain("No binders.");
});

test("keeps control characters of a text away from the terminal", async () => {
  write("ses_1", [ev("finding", { title: "Bad\x1b]52;c;eA==\x07 title", body: "Bad \x1b[31mbody\x1b[0m" })]);
  await open();
  await press("return");
  expect(frame()).toContain("Bad]52;c;eA== title");
  expect(frame()).toContain("Bad body");
  expect(frame()).not.toMatch(/[\x00-\x09\x0b-\x1f]/);
});

test("searches the text of the tab", async () => {
  write("ses_1", [ev("note", { title: "Apple" }), ev("note", { title: "Bean", body: "green" })]);
  await open();
  await press("/");
  await setup.mockInput.typeText("green");
  await settle();
  expect(frame()).toContain("Bean");
  expect(frame()).not.toContain("Apple");
  await press("return", "escape");
  expect(frame()).toContain("Apple");
  expect(closed).toBe(0);
});

test("shows new events, and stays on the newest entry", async () => {
  write("ses_1", [ev("note", { title: "First" })]);
  await open({ height: 12 });
  append("ses_1", ...Array.from({ length: 30 }, (_, i) => ev("note", { title: `Note ${i}.` })));
  await settle();
  await settle();
  expect(selected()).toContain("Note 29.");
  await press("up", "g");
  append("ses_1", ev("note", { title: "Late" }));
  await settle();
  await settle();
  expect(selected()).toContain("First");
});

test("scrolls through a text that is taller than the panel before it selects the next row", async () => {
  const body = Array.from({ length: 40 }, (_, i) => `Line ${i}.`).join("\n\n");
  write("ses_1", [ev("note", { title: "Long", body }), ev("note", { title: "After" })]);
  await open({ height: 16 });
  await press("g", "return");
  expect(selected()).toContain("Long");
  const seen = new Set<string>();
  const look = () => frame().match(/Line \d+\./g)?.forEach((line) => seen.add(line));
  look();
  for (let i = 0; i < 60 && !selected().includes("After"); i++) {
    await press("down");
    look();
  }
  expect(selected()).toContain("After");
  expect(seen.size).toBe(40);
  for (let i = 0; i < 60 && !selected().includes("Long"); i++) await press("up");
  expect(selected()).toContain("Long");
});

test("saves the user's edit of the plan", async () => {
  write("ses_1", [plan()]);
  await open();
  edit = (file) => writeFileSync(file, readFileSync(file, "utf8").replace("## Viewer", "## Screen"));
  await press("2", "e");
  await settle();
  expect(frame()).toContain("Saved as revision 2.");
  expect(frame()).toContain("2 Screen");
  const events = readFileSync(join(dir, "ses_1", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as BinderEvent);
  expect(deriveCached(events).revisions.at(-1)!.event.author).toEqual({ kind: "human", name: "User" });
});

test("asks before it replaces a plan that changed meanwhile, and keeps the file on no", async () => {
  write("ses_1", [plan()]);
  await open();
  edit = (file) => {
    writeFileSync(file, readFileSync(file, "utf8").replace("Why.", "Mine."));
    append("ses_1", plan({ markdown: "# Goal\n\nTheirs." }));
  };
  answer = false;
  await press("2", "e");
  await settle();
  expect(asked[0]).toContain("The plan changed while you edited");
  expect(frame()).toContain("Not saved.");
  answer = true;
  await press("shift+r");
  await settle();
  expect(frame()).toContain("Mine.");
});

test("opens another binder's plan as a read-only copy", async () => {
  write("ses_1", [plan()]);
  write("ses_2", [plan({ markdown: "# Other" })]);
  await open();
  await press("l", "down", "return", "2", "e");
  await settle();
  expect(ran[0]).toContain("plan-revision-1.md");
  expect(frame()).toContain("read-only copy");
});

test("a click selects a row, a second one opens it; a click on a tab goes there", async () => {
  write("ses_1", [ev("note", { title: "One", body: "Inside" }), ev("note", { title: "Two" })]);
  await open();
  const line = (text: string) => frame().split("\n").findIndex((l) => l.includes(text));
  await setup.mockMouse.click(20, line("Note: One"));
  await settle();
  expect(selected()).toContain("One");
  await setup.mockMouse.click(20, line("Note: One"));
  await settle();
  expect(frame()).toContain("Inside");
  const tabs = frame().split("\n")[1]!;
  await setup.mockMouse.click(tabs.indexOf("Findings") + 1, 1);
  await settle();
  expect(frame()).toContain("No findings.");
});
