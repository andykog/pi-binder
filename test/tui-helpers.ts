import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { MarkdownTheme } from "@earendil-works/pi-tui";
import { vi } from "vitest";
import type { BinderEvent, Manifest } from "../src/store.ts";
import type { SessionLink, System } from "../src/view/actions.ts";
import type { Palette } from "../src/view/style.ts";
import { BinderViewer } from "../src/tui/viewer.ts";
import type { Start } from "../src/tui/viewer.ts";

/** No colors: snapshots show the text only. */
export const plain: Palette = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
  bold: (text) => text,
};

/** Wraps text as `<token>text</token>`, to see which color or background a part got. */
export const tagged: Palette = {
  fg: (color, text) => `<${color}>${text}</${color}>`,
  bg: (color, text) => `<${color}>${text}</${color}>`,
  bold: (text) => `<b>${text}</b>`,
};

const id = (text: string): string => text;
export const plainMarkdown: MarkdownTheme = {
  heading: id,
  link: id,
  linkUrl: id,
  code: id,
  codeBlock: id,
  codeBlockBorder: id,
  quote: id,
  quoteBorder: id,
  hr: id,
  listBullet: id,
  bold: id,
  italic: id,
  strikethrough: id,
  underline: id,
};

export const KEYS = {
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  enter: "\r",
  escape: "\x1b",
  tab: "\t",
  shiftTab: "\x1b[Z",
  backspace: "\x7f",
  pageUp: "\x1b[5~",
  pageDown: "\x1b[6~",
  ctrlF: "\x06",
  ctrlB: "\x02",
  ctrlD: "\x04",
  ctrlU: "\x15",
  space: " ",
};

// ---------------------------------------------------------------------------------------------------------------------
// Binders on disk, with fixed ids and times

let counter = 0;

export function ev(type: string, fields: Record<string, unknown> = {}): BinderEvent {
  counter++;
  const prefix = { plan: "pln", finding: "fnd", verification: "ver", update: "upd", meta: "met" }[type] ?? "rec";
  return {
    id: `${prefix}_T${String(counter).padStart(4, "0")}`,
    type,
    ts: "2025-12-16T10:00:00.000Z",
    session: "root-1",
    recorded_by: { name: "main", model: null },
    author: { kind: "agent", name: "main" },
    ...fields,
  };
}

export const at = (time: string, day = "2025-12-16") => ({ ts: `${day}T${time}:00.000Z` });

export function writeBinder(storageDir: string, rootId: string, events: BinderEvent[], manifest: Partial<Manifest> | null = {}): string {
  const dir = join(storageDir, rootId);
  mkdirSync(join(dir, "artifacts"), { recursive: true });
  if (manifest) {
    const full: Manifest = {
      schema: 1,
      root_session_id: rootId,
      root_session_file: `/sessions/${rootId}.jsonl`,
      cwd: "/work/pi-binder",
      repo_name: "pi-binder",
      repo_remote: null,
      started_at: "2025-12-16T09:00:00.000Z",
      forked_from: null,
      ...manifest,
    };
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(full));
  }
  writeFileSync(join(dir, "events.jsonl"), events.map((e) => `${JSON.stringify(e)}\n`).join(""));
  return dir;
}

/** The example binder of the plan's Timeline mockup (shortened): two days, artifacts, links, a comment, a deviation. */
export function sampleEvents(): BinderEvent[] {
  counter = 0;
  const reviewer = { kind: "agent", name: "reviewer" };
  const user = { kind: "human", name: "User" };
  const race = ev("finding", { ...at("10:05"), title: "Race in manifest create", body: "Two sessions can create manifest.json at once; the second write wins.", severity: "P1", file: "src/store.ts", line: 42, step: 1, author: reviewer, head: "9f8e7d6aaaaaaa" });
  const unused = ev("finding", { ...at("10:08"), title: "Unused import", severity: "P4", author: reviewer });
  return [
    ev("meta", { key: "session", value: "/sessions/root-1.jsonl", parent: null }),
    ev("meta", { key: "branch", value: "feat/binder-store" }),
    ev("meta", { key: "pr", value: "https://github.com/ak/pi-binder/pull/7", number: 7 }),
    ev("requirement", { ...at("09:01"), title: "works without pi-subagents", author: user }),
    ev("plan", {
      ...at("09:10"),
      markdown: "# pi-binder extension\n\nStore, copy, view.",
      steps: [
        { n: 1, title: "Store and tools" },
        { n: 2, title: "Copy plan" },
        { n: 3, title: "Session lookup" },
      ],
      reset: [],
    }),
    ev("update", { ...at("09:20"), step: 1, action: "start" }),
    ev("update", { ...at("09:50"), step: 1, action: "resolve", commit: "a1b2c3d1234567" }),
    ev("verification", {
      ...at("09:55"),
      title: "npm test",
      result: "pass",
      step: 1,
      body: "52 tests passed",
      artifacts: [{ path: "artifacts/aaaaaaaaaaaa-test-output.txt", caption: "Full test log", size: 3072 }],
    }),
    race,
    unused,
    ev("update", { ...at("10:09"), about: unused.id, action: "cancel", note: "Used by the next step", author: reviewer }),
    ev("deviation", {
      ...at("10:20"),
      title: "Pi's diff helpers instead of jsdiff",
      body: "Planned jsdiff. Used Pi's generateDiffString and renderDiff: same look as the edit tool, one dependency less.",
      step: 2,
      head: "a1b2c3d1234567",
      dirty: true,
      artifacts: [{ path: "artifacts/bbbbbbbbbbbb-diff-view.png", caption: "Plan edits diff", size: 14336 }],
    }),
    ev("plan", {
      ...at("10:25"),
      markdown: "# pi-binder extension\n\nStore, copy, view.\n\nSession lookup.",
      steps: [
        { n: 1, title: "Store and tools" },
        { n: 2, title: "Copy plan" },
        { n: 3, title: "Session lookup" },
        { n: 4, title: "TUI viewer" },
      ],
      reset: [],
    }),
    ev("update", { ...at("10:30", "2025-12-17"), about: race.id, action: "resolve", commit: "d4e5f6a9999999", note: "Lock with O_EXCL; the second create retries.", head: "d4e5f6a9999999" }),
    ev("finding", {
      ...at("11:00", "2025-12-17"),
      title: "Why not a lock file?",
      source: "github",
      external_id: "c1",
      author: { kind: "human", name: "alice" },
    }),
    ev("note", { ...at("11:05", "2025-12-17"), title: "try a lock file", author: { kind: "bot", name: "ci-bot" } }),
    ev("verification", { ...at("11:30", "2025-12-17"), title: "TUI at 120 columns", result: "fail", step: 4, artifacts: [{ path: "artifacts/cccccccccccc-tui.png", caption: "Timeline at 120 columns", size: 215040 }] }),
  ];
}

/** A viewer over a storage dir, with a fake `tui`. */
export function makeViewer(storageDir: string, start: Start, options: { rows?: number; currentRootId?: string; palette?: Palette; session?: SessionLink; system?: Partial<System>; editor?: string; watchMs?: number } = {}) {
  const tui = { terminal: { rows: options.rows ?? 100 }, requestRender: vi.fn(), stop: vi.fn(), start: vi.fn() };
  const done = vi.fn();
  const palette = { ...(options.palette ?? plain) };
  const viewer = new BinderViewer(
    {
      tui,
      palette,
      keybindings: new KeybindingsManager(TUI_KEYBINDINGS),
      markdownTheme: plainMarkdown,
      storageDir: () => storageDir,
      lastTabs: new Map(),
      defaultTab: () => "timeline",
      currentRootId: options.currentRootId,
      timeZone: "UTC",
      editor: () => options.editor,
      session: options.session,
      // A fake terminal: nothing is written to the real one, and no program runs unless a test says so.
      system: { run: () => ({ status: 0 }), write: () => {}, platform: "linux", env: {}, ...options.system },
      watchMs: options.watchMs ?? 0,
    },
    done,
    start,
  );
  return {
    viewer,
    tui,
    done,
    render: (width = 80) => viewer.render(width),
    /** The rendered screen as one string. */
    text: (width = 80) => stripTerminalSequences(viewer.render(width).join("\n")),
    /** The tab bar with the current tab, which is bold, in brackets. */
    bar: (width = 100) => {
      const { bold } = palette;
      palette.bold = (text) => `[${text}]`;
      try {
        return viewer["screen"].bar(width - 2);
      } finally {
        palette.bold = bold;
      }
    },
    press: (...keys: string[]) => keys.forEach((k) => viewer.handleInput(k)),
    /** The row with the selection gutter. */
    selected: (width = 80) => viewer.render(width).find((l) => l.includes("▌")),
  };
}

/** Moves the selection to the first row whose line contains `needle` (looks up, then down). */
export function goTo(v: ReturnType<typeof makeViewer>, needle: string): void {
  const found = () => v.selected()?.includes(needle) === true;
  for (const key of [KEYS.up, KEYS.down]) {
    for (let i = 0; i < 100 && !found(); i++) {
      const before = v.selected();
      v.press(key);
      if (v.selected() === before) break;
    }
    if (found()) return;
  }
  throw new Error(`no row with "${needle}"; selected: ${v.selected()}`);
}

/** A finding with a long title and a long body, a plan and a step, for wrapping and the 12-line cap. */
export function longEvents(): BinderEvent[] {
  counter = 100;
  const body = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");
  return [
    ev("meta", { key: "session", value: "/sessions/root-9.jsonl", parent: null }),
    ev("finding", {
      ...at("10:00"),
      session: "root-9",
      title: "The reviewer found that two sessions creating the manifest at the same time can both pass the exclusive-create check on a network file system",
      body,
      severity: "major",
      author: { kind: "agent", name: "reviewer" },
    }),
    ev("note", { ...at("10:01"), session: "root-9", title: "After" }),
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// A binder with a plan that changed, steps in every state, deviations, comments and real artifact files

/** A 1x1 PNG. */
export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** The header of a PNG of this size: enough for the dimensions that an inline image is laid out by; no pixels. */
export function pngOfSize(width: number, height: number): Buffer {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "ascii");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

export function writeArtifact(storageDir: string, rootId: string, name: string, content: string | Buffer): void {
  mkdirSync(join(storageDir, rootId, "artifacts"), { recursive: true });
  writeFileSync(join(storageDir, rootId, "artifacts", name), content);
}

export interface TabFixture {
  events: BinderEvent[];
  ids: { raceFinding: string; unusedFinding: string; oldStepFinding: string; plan1: string; plan2: string; deviation: string; comment1: string };
}

/** Steps: 1 done, 2 in progress (check, finding, deviation), 3 reset by revision 2, 4 blocked, 5 cancelled. */
export function tabFixture(): TabFixture {
  counter = 200;
  const reviewer = { kind: "agent", name: "reviewer" };
  const user = { kind: "human", name: "User" };
  const plan1 = ev("plan", {
    ...at("09:10"),
    markdown: "# pi-binder extension\n\nStore, copy, view.\n\n## Steps\n\n- Store and tools\n- Copy plan",
    steps: [
      { n: 1, title: "Store and tools", description: "Create the store and the tools." },
      { n: 2, title: "Copy plan", description: "Copy steps and their statuses from another binder." },
      { n: 3, title: "Context injection" },
      { n: 4, title: "TUI viewer" },
      { n: 5, title: "Docs" },
    ],
    reset: [],
  });
  const oldStepFinding = ev("finding", { ...at("09:40"), title: "Hook runs twice", body: "The hook fires on resume and on start.", severity: "P2", step: 3, author: reviewer });
  const raceFinding = ev("finding", { ...at("10:05"), title: "Copy drops blocked notes", body: "A blocked step loses its note when it is copied.", severity: "P1", file: "src/plan.ts", line: 312, step: 2, author: reviewer, head: "9f8e7d6aaaaaaa" });
  const unusedFinding = ev("finding", { ...at("10:08"), title: "Unused import", severity: "P4", author: reviewer });
  const deviation = ev("deviation", {
    ...at("10:20"),
    title: "Pi's diff helpers instead of jsdiff",
    body: "Planned jsdiff. Used Pi's generateDiffString and renderDiff: same look as the edit tool, one dependency less.",
    step: 2,
    head: "a1b2c3d1234567",
    dirty: true,
    cites: [unusedFinding.id],
    artifacts: [{ path: "artifacts/bbbbbbbbbbbb-diff-view.png", caption: "Plan edits diff", size: PNG.length }],
  });
  const comment1 = ev("finding", { ...at("11:00", "2025-12-17"), title: "Why not a lock file?", body: "Would a lock file be simpler than O_EXCL?", source: "github", external_id: "c1", thread: "t1", author: { kind: "human", name: "alice" } });
  const plan2 = ev("plan", {
    ...at("10:25"),
    markdown: "# pi-binder extension\n\nStore, copy, view.\n\n## Steps\n\n- Store and tools\n- Copy plan\n- Session lookup",
    steps: [
      { n: 1, title: "Store and tools", description: "Create the store and the tools." },
      { n: 2, title: "Copy plan", description: "Copy steps and their statuses from another binder." },
      { n: 3, title: "Session lookup" },
      { n: 4, title: "TUI viewer", description: "Tabs and links." },
      { n: 5, title: "Docs" },
    ],
    reset: [3],
  });
  const events = [
    ev("meta", { key: "session", value: "/sessions/tabs.jsonl", parent: null }),
    ev("meta", { key: "branch", value: "feat/binder-viewer" }),
    plan1,
    ev("update", { ...at("09:20"), step: 1, action: "start" }),
    ev("update", { ...at("09:30"), step: 1, action: "resolve", commit: "a1b2c3d1234567" }),
    ev("verification", { ...at("09:35"), title: "npm test", result: "pass", step: 1, body: "52 tests passed" }),
    oldStepFinding,
    ev("update", { ...at("09:50"), step: 2, action: "start" }),
    ev("verification", {
      ...at("10:00"),
      title: "npm test",
      result: "fail",
      step: 2,
      body: "2 tests failed",
      artifacts: [{ path: "artifacts/aaaaaaaaaaaa-test-output.txt", caption: "Full test log", size: 120 }],
    }),
    raceFinding,
    unusedFinding,
    ev("update", { ...at("10:09"), about: unusedFinding.id, action: "cancel", note: "Used by the next step", author: reviewer }),
    deviation,
    plan2,
    ev("update", { ...at("10:40"), step: 4, action: "block", note: "Needs pi-subagents layout" }),
    ev("update", { ...at("10:41"), step: 5, action: "cancel", note: "Covered by step 3" }),
    ev("update", { ...at("10:45"), about: raceFinding.id, action: "reply", note: "Which notes exactly?", author: user }),
    ev("update", { ...at("10:50", "2025-12-17"), about: raceFinding.id, action: "block", note: "Waiting for the answer" }),
    ev("deviation", { ...at("10:55", "2025-12-17"), title: "Fixed a crash on an empty events.jsonl", body: "Not part of any step." }),
    comment1,
    ev("finding", { ...at("11:05", "2025-12-17"), title: "O_EXCL is not safe on NFS", source: "github", external_id: "c2", thread: "t1", author: { kind: "human", name: "bob" } }),
    ev("finding", { ...at("11:10", "2025-12-17"), title: "Typo in the README", source: "github", external_id: "c3", thread: "t2", author: { kind: "human", name: "alice" } }),
    ev("update", { ...at("11:20", "2025-12-17"), about: unusedFinding.id, action: "reopen", note: "Not used after all" }),
    ev("update", { ...at("11:25", "2025-12-17"), about: unusedFinding.id, action: "cancel", note: "Used by the next step" }),
    ev("update", { ...at("11:30", "2025-12-17"), about: comment1.id, action: "resolve", note: "Answered in the PR" }),
  ];
  return { events, ids: { raceFinding: raceFinding.id, unusedFinding: unusedFinding.id, oldStepFinding: oldStepFinding.id, plan1: plan1.id, plan2: plan2.id, deviation: deviation.id, comment1: comment1.id } };
}

/** Writes the fixture binder and its artifact files. */
export function writeTabBinder(storageDir: string, rootId = "tabs", extra: Partial<Manifest> = {}): TabFixture {
  const fixture = tabFixture();
  writeBinder(storageDir, rootId, fixture.events, extra);
  writeArtifact(storageDir, rootId, "aaaaaaaaaaaa-test-output.txt", Array.from({ length: 20 }, (_, i) => `test line ${i + 1}`).join("\n") + "\n");
  writeArtifact(storageDir, rootId, "bbbbbbbbbbbb-diff-view.png", PNG);
  return fixture;
}
