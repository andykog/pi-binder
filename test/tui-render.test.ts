import { visibleWidth } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { makeTempDir } from "./helpers.ts";
import { ev, goTo, KEYS, longEvents, makeViewer, sampleEvents, tagged, writeBinder } from "./tui-helpers.ts";

let dir: string;
beforeEach(() => {
  dir = makeTempDir();
});

const timeline = (rootId = "root-1") => ({ view: "binder", rootId }) as const;

describe("binder list", () => {
  beforeEach(() => {
    writeBinder(dir, "root-1", sampleEvents());
    writeBinder(dir, "root-2", [ev("meta", { key: "branch", value: "main" }), ev("finding", { title: "A" }), ev("finding", { title: "B" })], { repo_name: "other-repo", started_at: "2025-12-10T09:00:00.000Z" });
    writeBinder(dir, "root-3", [ev("plan", { markdown: "# Fix the flaky copy test", steps: [], reset: [] }), ev("meta", { key: "branch", value: "fix/flaky-copy-test" })], { repo_name: "pi-subagents", started_at: "2025-12-20T09:00:00.000Z" });
  });

  for (const width of [80, 120]) {
    it(`lists the current binder first, then newest first, at ${width} columns`, () => {
      const v = makeViewer(dir, { view: "list" }, { rows: 24, currentRootId: "root-1" });
      expect(v.text(width)).toMatchSnapshot();
    });
  }

  it("says there is no binder for the session above the list", () => {
    const v = makeViewer(dir, { view: "list", notice: "This session has no binder yet." }, { rows: 24 });
    expect(v.text()).toMatchSnapshot();
  });

  it("shows a filtered list and an empty list", () => {
    const filtered = makeViewer(dir, { view: "list", query: "flaky" }, { rows: 24 });
    expect(filtered.text()).toMatchSnapshot();
    const none = makeViewer(dir, { view: "list", query: "nothing like this" }, { rows: 24 });
    expect(none.text()).toMatchSnapshot();
    const empty = makeViewer(makeTempDir(), { view: "list" }, { rows: 24 });
    expect(empty.text()).toMatchSnapshot();
  });
});

describe("Timeline", () => {
  beforeEach(() => {
    writeBinder(dir, "root-1", sampleEvents());
  });

  for (const width of [80, 120]) {
    it(`collapsed, with artifacts, day separators and badges, at ${width} columns`, () => {
      const v = makeViewer(dir, timeline(), { rows: 40, currentRootId: "root-1" });
      expect(v.text(width)).toMatchSnapshot();
    });

    it(`with open entries (finding with links, deviation with an open artifact, plan revision), at ${width} columns`, () => {
      const v = makeViewer(dir, timeline(), { rows: 70, currentRootId: "root-1" });
      goTo(v, "Race in manifest create"); // the resolve entry
      v.press(KEYS.enter);
      goTo(v, "Deviation");
      v.press(KEYS.enter);
      goTo(v, "diff-view.png");
      v.press(KEYS.enter);
      goTo(v, "Plan revision 2");
      v.press(KEYS.enter);
      goTo(v, "Comment: Why not");
      expect(v.text(width)).toMatchSnapshot();
    });
  }

  it("shows the links of a finding (file, step) and selects a link row", () => {
    const v = makeViewer(dir, timeline(), { rows: 40 });
    goTo(v, "⚑ Finding: Race in manifest create");
    v.press(KEYS.enter, KEYS.down);
    expect(v.selected()).toContain("→ src/store.ts:42");
    expect(v.text()).toContain("→ step 1 Store and tools");
    expect(v.text()).toContain("↑↓ move · Enter open in editor · y copy path · r reveal · p parent");
  });

  it("wraps the full title of an open entry and moves author and badges to the meta line", () => {
    writeBinder(dir, "root-9", longEvents());
    const v = makeViewer(dir, timeline("root-9"), { rows: 40 });
    goTo(v, "The reviewer found");
    expect(v.selected()).toContain("The reviewer found");
    expect(v.selected()).toContain("reviewer");
    v.press(KEYS.enter);
    expect(v.text(80)).toMatchSnapshot();
  });

  it("caps an open body at 12 lines with a row that shows the rest", () => {
    writeBinder(dir, "root-9", longEvents());
    const v = makeViewer(dir, timeline("root-9"), { rows: 80 });
    goTo(v, "The reviewer found");
    v.press(KEYS.enter);
    expect(v.text()).toMatch(/▸ \d+ more lines/);
    expect(v.text()).not.toContain("Line 30 of the body.");
    goTo(v, "more lines");
    v.press(KEYS.enter);
    expect(v.text()).not.toMatch(/more lines/);
    expect(v.text()).toContain("Line 30 of the body.");
  });

  it("opens an empty binder (only the session event) and a binder without a plan", () => {
    writeBinder(dir, "empty", [ev("meta", { key: "session", value: "/s.jsonl", parent: null })]);
    expect(makeViewer(dir, timeline("empty"), { rows: 20 }).text()).toMatchSnapshot();

    writeBinder(dir, "no-plan", [ev("requirement", { title: "No plan here", author: { kind: "human", name: "User" } }), ev("note", { title: "Just a note" })]);
    expect(makeViewer(dir, timeline("no-plan"), { rows: 20 }).text()).toMatchSnapshot();
  });
});

describe("wide characters", () => {
  const wide = () => [
    ev("meta", { key: "branch", value: "機能/ブランチ" }),
    ev("plan", { markdown: "# 日本語のタイトル 🎉", steps: [], reset: [] }),
    ev("finding", {
      ts: "2025-12-16T10:05:00.000Z",
      title: "競合状態：二つのセッションが同時にマニフェストを作成する 🔥 and then a long English tail to make it wrap",
      body: "本文です。日本語と emoji 🎉🎉🎉 の混在。\n\n二つ目の段落。",
      severity: "P1",
      author: { kind: "agent", name: "レビュー担当🤖" },
      artifacts: [{ path: "artifacts/dddddddddddd-shot.png", caption: "スクリーンショット 📸 全画面のタイムライン表示", size: 2048 }],
    }),
    ev("note", { ts: "2025-12-16T10:06:00.000Z", title: "メモ 📝", author: { kind: "human", name: "田中太郎" } }),
  ];

  for (const width of [40, 80, 120]) {
    it(`keeps every line exactly ${width} columns wide with an open entry and a selected row`, () => {
      writeBinder(dir, "wide", wide(), { repo_name: "リポジトリ" });
      const v = makeViewer(dir, timeline("wide"), { rows: 40, currentRootId: "wide" });
      const check = (what: string) => {
        for (const [i, line] of v.render(width).entries()) expect(visibleWidth(line), `${what}, line ${i}: ${line}`).toBe(width);
      };
      check("collapsed");
      goTo(v, "競合状態");
      check("selected");
      v.press(KEYS.enter);
      check("open");
      expect(v.text(width)).toContain("本文です");
      goTo(v, "shot.png");
      check("artifact selected");
      v.press(KEYS.enter);
      check("artifact open");
      goTo(v, "メモ");
      check("last row selected");
    });

    it(`keeps the binder list ${width} columns wide`, () => {
      writeBinder(dir, "wide", wide(), { repo_name: "リポジトリ" });
      const v = makeViewer(dir, { view: "list" }, { rows: 20, currentRootId: "wide" });
      for (const line of v.render(width)) expect(visibleWidth(line), line).toBe(width);
    });
  }
});

describe("colors", () => {
  beforeEach(() => {
    writeBinder(dir, "root-1", sampleEvents());
  });

  it("paints the selected row with selectedBg, levels by severity, and authors by kind", () => {
    const v = makeViewer(dir, timeline(), { rows: 40, currentRootId: "root-1", palette: tagged });
    // The tags are visible characters, so use a wide screen.
    const text = v.text(220);
    expect(v.selected(220)).toContain("<selectedBg>");
    expect(v.selected(220)).toContain("<accent>▌</accent>");
    expect(text).toContain("<error>P1</error>"); // P1: strong
    expect(text).toContain("<dim>P4</dim>"); // P4: dim
    expect(text).toContain("<accent>User</accent>"); // human
    expect(text).toContain("<warning>ci-bot</warning>"); // bot
    expect(text).toContain("<accent>alice (gh)</accent>");
  });

  it("dims the tabs that have nothing in them; one whose items the default filter hides is not empty", () => {
    const finding = ev("finding", { title: "Fixed" });
    writeBinder(dir, "sparse", [finding, ev("update", { about: finding.id, action: "resolve" })]);
    const v = makeViewer(dir, timeline("sparse"), { rows: 20, palette: tagged });
    expect(v.render(220)[1]).toContain("<b><accent>[Timeline]</accent></b>  <dim>Plan</dim>  <dim>Steps</dim>  <muted>Findings (0)</muted>  <dim>Artifacts (0)</dim>  <dim>Records (0)</dim>");
    v.press("6"); // it still opens
    expect(v.render(220)[1]).toContain("<b><accent>[Records (0)]</accent></b>");
  });

  it("gives human and bot entries a title color that agent entries do not have", () => {
    const v = makeViewer(dir, timeline(), { rows: 40, palette: tagged });
    const lines = v.render(220);
    expect(lines.find((l) => l.includes("Requirement: works"))).toContain("<accent>Requirement: works without pi-subagents</accent>");
    expect(lines.find((l) => l.includes("Note: try a lock file"))).toContain("<warning>Note: try a lock file</warning>");
    expect(lines.find((l) => l.includes("Check: npm test"))).not.toContain("<accent>Check");
  });
});
