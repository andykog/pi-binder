import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { RowTree } from "../src/tui/rows.ts";
import type { Node } from "../src/tui/rows.ts";
import { printable } from "../src/tui/keys.ts";
import { authorName, formatSize, makeClock, severityLevel } from "../src/view/style.ts";
import { plain, tagged } from "./tui-helpers.ts";

const env = { palette: plain, markdown: (text: string) => text.split("\n") };
const entry = (key: string, extra: Partial<Node> = {}): Node => ({ key, kind: "entry", icon: "●", title: key, ...extra });
const link = (key: string): Node => ({ key, kind: "link", title: key, link: { type: "url", url: "x" } });
const render = (tree: RowTree, width = 60) => tree.render(width).lines.map((l) => stripTerminalSequences(l).trimEnd());

describe("RowTree", () => {
  it("draws open content under a dim bar, and a nested open item draws its own", () => {
    const tree = new RowTree(env);
    tree.setNodes([
      entry("top", { body: { lines: ["body"] }, children: [link("go"), entry("inner", { body: { lines: ["inner body"] } })] }),
      entry("after"),
    ]);
    tree.open.add("top");
    tree.open.add("inner");
    expect(render(tree)).toEqual([
      "▌ ▾ ● top",
      "  │ body",
      "  │ → go",
      "  │ ▾ ● inner",
      "  │ │ inner body",
      "    ● after",
    ]);
  });

  it("puts attached rows under a collapsed row without a bar, and under the bar when it is open", () => {
    const tree = new RowTree(env);
    tree.setNodes([entry("a", { body: { lines: ["text"] }, attached: [entry("art", { openable: true, body: { lines: ["3 KB"] } })] })]);
    expect(render(tree)).toEqual(["▌ ▸ ● a", "    ▸ ● art"]);
    tree.open.add("a");
    tree.open.add("art");
    tree.invalidate();
    expect(render(tree)).toEqual(["▌ ▾ ● a", "  │ text", "  │ ▾ ● art", "  │ │ 3 KB"]);
  });

  it("aligns trail, author and badge at the right edge and cuts the title first", () => {
    const tree = new RowTree(env);
    tree.setNodes([entry("A fairly long title that has to be cut short", { trail: "❏ 2", author: "reviewer", badge: "P1 open" })]);
    const [line] = tree.render(50).lines.map((l) => stripTerminalSequences(l));
    expect(line).toHaveLength(50);
    expect(line).toMatch(/…\s+❏ 2  reviewer  P1 open $/);
    // a narrow screen drops the author before it cuts the title further
    const [narrow] = render(tree, 40);
    expect(narrow).not.toContain("reviewer");
    expect(narrow).toContain("❏ 2  P1 open");
  });

  it("shows `▸ N earlier` for a long thread and the whole thread after Enter", () => {
    const tree = new RowTree(env);
    const children = Array.from({ length: 10 }, (_, i) => link(`u${i}`));
    tree.setNodes([entry("thread", { tail: 8, children })]);
    tree.open.add("thread");
    const lines = render(tree);
    expect(lines.filter((l) => l.includes("→"))).toHaveLength(8);
    expect(lines).toContain("  │ ▸ 2 earlier");
    expect(lines.join("\n")).not.toContain("u1\n");
    tree.select("thread#earlier");
    expect(tree.activate()).toEqual({ kind: "expanded" });
    expect(render(tree).filter((l) => l.includes("→"))).toHaveLength(10);
  });

  it("caps only the children flagged as thread, and keeps the links above them", () => {
    const tree = new RowTree(env);
    const thread = Array.from({ length: 10 }, (_, i) => entry(`u${i}`, { thread: true }));
    tree.setNodes([entry("item", { tail: 8, children: [link("l1"), link("l2"), ...thread, entry("art")] })]);
    tree.open.add("item");
    const lines = render(tree);
    expect(lines).toContain("  │ → l1");
    expect(lines).toContain("  │ → l2");
    expect(lines).toContain("  │   ● art");
    expect(lines.filter((l) => /● u\d/.test(l))).toHaveLength(8);
    // the row sits where the hidden ones were: after the links, before the thread
    expect(lines.findIndex((l) => l.includes("▸ 2 earlier"))).toBe(lines.findIndex((l) => l.includes("● u2")) - 1);
  });

  it("shows `openTitle` while open, no marker with `marker: false`, and no icon cell with an empty icon", () => {
    const tree = new RowTree(env);
    tree.setNodes([
      entry("step", { title: "1  A  ✓ done", openTitle: "A", body: { lines: ["text"] } }),
      entry("art", { marker: false, openable: true, body: { lines: ["size"] } }),
      entry("group", { icon: "", title: "Earlier steps", children: [entry("inner")] }),
    ]);
    expect(render(tree)).toEqual(["▌ ▸ ● 1  A  ✓ done", "    ● art", "  ▸ Earlier steps"]);
    tree.open.add("step");
    tree.open.add("art");
    tree.invalidate();
    expect(render(tree).slice(0, 4)).toEqual(["▌ ▾ ● A", "  │ text", "    ● art", "  │ size"]);
  });

  it("finds a node by ref, and a jump opens what is above it and puts it near the top", () => {
    const tree = new RowTree(env);
    const nodes: Node[] = [entry("a"), entry("group", { children: [entry("deep", { ref: "event:x", body: { lines: ["body"] } })] }), entry("z")];
    tree.setNodes(nodes);
    expect(tree.find("event:nope")).toBeUndefined();
    expect(tree.find("event:x")?.path.map((n) => n.key)).toEqual(["group"]);
    expect(tree.reveal("event:x")).toBe(true);
    expect(tree.reveal("event:nope")).toBe(false);
    const { reveal, top } = tree.render(60);
    expect(tree.selected).toBe("deep");
    expect([reveal, top]).toEqual([true, true]);
    expect(render(tree)).toEqual(["    ● a", "  ▾ ● group", "▌ │ ▾ ● deep", "  │ │ body", "    ● z"]);
    tree.select("a");
    expect(tree.render(60).top).toBe(false);
  });

  it("a jump shows the thread row that `▸ N earlier` hides", () => {
    const tree = new RowTree(env);
    const thread = Array.from({ length: 10 }, (_, i) => entry(`u${i}`, { thread: true, ref: `r${i}` }));
    tree.setNodes([entry("item", { tail: 8, children: thread })]);
    tree.reveal("r0");
    expect(render(tree).join("\n")).toContain("● u0");
    expect(render(tree).join("\n")).not.toContain("earlier");
  });

  it("keeps the blank lines of a preview made for the width (an inline image), but trims Markdown and lines", () => {
    const tree = new RowTree(env);
    tree.setNodes([entry("img", { openable: true, body: { render: () => ({ lines: ["\x1b_Gimage\x1b\\", "", ""] }) } }), entry("txt", { body: { lines: ["text", "", ""] } })]);
    tree.open.add("img");
    tree.open.add("txt");
    expect(tree.rows(60).filter((r) => r.kind === "content").map((r) => r.lines.length)).toEqual([3, 1]);
  });

  it("skips rows that cannot be selected, and falls back to the parent when the selected row disappears", () => {
    const tree = new RowTree(env, "last");
    tree.setNodes([{ key: "d", kind: "day", title: "── day ──" }, entry("a"), entry("b", { children: [link("l")] })]);
    expect(tree.selected).toBeUndefined();
    tree.render(60);
    expect(tree.selected).toBe("b");
    tree.open.add("b");
    tree.select("l");
    tree.setNodes([{ key: "d", kind: "day", title: "── day ──" }, entry("a"), entry("b")]);
    tree.render(60);
    expect(tree.selected).toBe("b");
    tree.move(-5);
    expect(tree.selected).toBe("a");
  });

  it("reports the line range of the selected row, with the day separator right above it", () => {
    const tree = new RowTree(env);
    tree.setNodes([entry("x"), { key: "d", kind: "day", title: "── day ──" }, entry("y")]);
    tree.select("y");
    const { focus, reveal } = tree.render(60);
    expect(focus).toEqual({ start: 1, end: 3 });
    expect(reveal).toBe(true);
    expect(tree.render(60).reveal).toBe(false);
  });

  it("paints the selected row with selectedBg, also after a reset inside the line", () => {
    const tree = new RowTree({ ...env, palette: tagged });
    tree.setNodes([entry("a long title that is cut at the edge of the screen for sure, yes")]);
    const [line] = tree.render(30).lines;
    expect(line!.startsWith("<selectedBg>")).toBe(true);
    expect(line).toContain("…\x1b[0m<selectedBg>");
  });
});

describe("style helpers", () => {
  it("recognizes severity levels case-insensitively and leaves other text alone", () => {
    const levels = { P0: 0, p1: 1, P4: 4, S1: 0, sev2: 1, SEV4: 3, critical: 0, Blocker: 0, major: 1, HIGH: 1, medium: 2, minor: 3, low: 3, nit: 4, trivial: 4 };
    for (const [text, level] of Object.entries(levels)) expect(severityLevel(text), text).toBe(level);
    for (const text of ["P5", "S0", "sev9", "urgent", "", "p", "warning", undefined]) expect(severityLevel(text), String(text)).toBeUndefined();
  });

  it("names authors: the root agent is left out", () => {
    const base = { id: "x", type: "note", ts: "", session: "root-1", recorded_by: { name: "main", model: null } };
    expect(authorName({ ...base, author: { kind: "agent", name: "main" } }, "root-1")).toBeUndefined();
    expect(authorName({ ...base, author: { kind: "agent", name: "Named session" }, recorded_by: { name: "Named session", model: null } }, "root-1")).toBeUndefined();
    expect(authorName({ ...base, session: "child-1", author: { kind: "agent", name: "subagent:3f2a" }, recorded_by: { name: "subagent:3f2a", model: null } }, "root-1")).toBe("subagent:3f2a");
    expect(authorName({ ...base, author: { kind: "agent", name: "reviewer" } }, "root-1")).toBe("reviewer");
    expect(authorName({ ...base, author: { kind: "human", name: "User" } }, "root-1")).toBe("User");
    expect(authorName({ ...base, author: { kind: "human" } }, "root-1")).toBe("User");
    expect(authorName({ ...base, source: "github", author: { kind: "human", name: "alice" } }, "root-1")).toBe("alice (gh)");
  });

  it("formats times in a time zone, and sizes", () => {
    const utc = makeClock("UTC");
    expect(utc.time("2025-12-16T10:05:00Z")).toBe("10:05");
    expect(utc.dayLabel("2025-12-16T10:05:00Z")).toBe("Tue 16 Dec");
    expect(utc.day("2025-12-16T23:59:00Z")).toBe("2025-12-16");
    expect(makeClock("Asia/Tokyo").day("2025-12-16T23:59:00Z")).toBe("2025-12-17");
    expect(utc.time("garbage")).toBe("??:??");
    expect([formatSize(412), formatSize(3072), formatSize(215040), formatSize(1.5 * 1024 * 1024)]).toEqual(["412 B", "3 KB", "210 KB", "1.5 MB"]);
  });

  it("tells typed characters from chords", () => {
    expect(printable("a")).toBe("a");
    expect(printable("G")).toBe("G");
    expect(printable(" ")).toBe(" ");
    expect(printable("\x06")).toBeUndefined();
    expect(printable("\x1b[A")).toBeUndefined();
    expect(printable("é")).toBe("é");
  });
});
