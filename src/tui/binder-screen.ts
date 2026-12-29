import { matchesKey, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { TAB_IDS } from "../config.ts";
import type { TabId } from "../config.ts";
import { toDoc } from "../plan-doc.ts";
import { telemetryRef } from "../session-read.ts";
import { readEvents } from "../store.ts";
import { buildArtifactsTab } from "./artifacts-tab.ts";
import { applyFilter, countRows, cycle, describeFilter, facetOptions, isFiltered, matchesFilter, NEEDS_ACTION, NO_FILTER, sameFilter, stateText } from "./filters.ts";
import type { Filter } from "./filters.ts";
import { buildFindings } from "./findings.ts";
import { loadBinderModel } from "./model.ts";
import type { BinderModel } from "./model.ts";
import { PlanTab } from "./plan-tab.ts";
import { buildRecords } from "./records-tab.ts";
import { RowTree } from "./rows.ts";
import type { GroupedRows, LinkTarget, Node } from "./rows.ts";
import { padLines } from "./screen.ts";
import type { Back, Hint, Screen, ScreenDeps } from "./screen.ts";
import { buildSteps } from "./steps.ts";
import { dim, printable, typedText } from "./style.ts";
import { buildTimeline } from "./timeline.ts";
import { Viewport } from "./viewport.ts";
import type { ScrollKey, Thumb } from "./viewport.ts";

const TAB_LABELS: Record<TabId, string> = {
  timeline: "Timeline",
  plan: "Plan",
  steps: "Steps",
  findings: "Findings",
  records: "Records",
  artifacts: "Artifacts",
};
/** The tabs that are lists of rows; Plan is text. */
const ROW_TABS = ["timeline", "steps", "findings", "artifacts", "records"] as const;
type RowTab = (typeof ROW_TABS)[number];

/** What a tab shows until the user changes the filters. */
const DEFAULT_FILTERS: Record<RowTab, Filter> = {
  timeline: NO_FILTER,
  steps: NO_FILTER,
  findings: { query: "", state: NEEDS_ACTION },
  artifacts: NO_FILTER,
  records: { query: "", state: "active" },
};

/** The text that `e` opens for an entry: its whole body, or its title when it has none. */
function bodyOf(node: Node): string {
  const body = node.body;
  if (body && "markdown" in body) return body.markdown;
  if (body && "lines" in body) return stripTerminalSequences(body.lines.join("\n"));
  return stripTerminalSequences(node.openTitle ?? node.title);
}

/** One binder with its tabs. Each tab has its own view, selection and scroll position. */
export class BinderScreen implements Screen {
  tab: TabId;
  private readonly trees: Record<RowTab, RowTree>;
  /** The rows of a tab are built again. */
  private readonly stale = new Set<RowTab>(ROW_TABS);
  /** The rows a tab was built with, before its filter: what the filter options come from. */
  private readonly raw = new Map<RowTab, Node[]>();
  /** The rows of Findings and Records as the last build made them: the filter groups them again without building them twice. */
  private readonly grouped = new Map<RowTab, GroupedRows>();
  /** The filter of a tab is applied again. */
  private readonly refilter = new Set<RowTab>();
  private readonly filters: Record<RowTab, Filter> = { ...DEFAULT_FILTERS };
  /** `search`: typing a search (`/`); `filter`: `t`, `a`, `s` change the filters (`f`). */
  private mode: "normal" | "search" | "filter" = "normal";
  private readonly plan: PlanTab;
  /** `t`: the Timeline shows the telemetry of the session files under the events. */
  private telemetry = false;
  /** The width the bar was last drawn for: a click finds the tabs with it. */
  private barWidth = 0;
  /** One per tab, and one for Plan edits. */
  private readonly viewports = new Map<TabId | "plan-edits", Viewport>();

  constructor(
    private readonly deps: ScreenDeps,
    private model: BinderModel,
  ) {
    const env = { palette: deps.palette, markdown: (t: string, w: number) => this.deps.markdown(t, w) };
    this.trees = {
      // Opens at the end, with the newest entry selected.
      timeline: new RowTree(env, "last"),
      steps: new RowTree(env),
      findings: new RowTree(env),
      artifacts: new RowTree(env),
      records: new RowTree(env),
    };
    this.plan = new PlanTab(deps, model);
    this.tab = deps.lastTabs.get(model.rootId) ?? deps.defaultTab();
  }

  get rootId(): string {
    return this.model.rootId;
  }

  private viewport(tab: TabId | "plan-edits" = this.tab === "plan" && this.plan.mode === "edits" ? "plan-edits" : this.tab): Viewport {
    let v = this.viewports.get(tab);
    if (!v) {
      v = new Viewport(this.deps.requestRender);
      this.viewports.set(tab, v);
    }
    return v;
  }

  private env() {
    return { model: this.model, palette: this.deps.palette, clock: this.deps.clock, telemetry: this.telemetry };
  }

  private build(tab: RowTab): Node[] {
    const env = this.env();
    const grouped = tab === "findings" ? buildFindings(env) : tab === "records" ? buildRecords(env) : undefined;
    if (grouped) this.grouped.set(tab, grouped);
    const nodes = grouped ? grouped.group() : tab === "timeline" ? buildTimeline(env) : tab === "steps" ? buildSteps(env) : buildArtifactsTab(env);
    if (nodes.length === 0) nodes.push({ key: "empty", kind: "info", title: dim(this.deps.palette, "Nothing recorded yet.") });
    return nodes;
  }

  /** The rows of a tab after its filter and search. */
  private shown(tab: RowTab): Node[] {
    const raw = this.raw.get(tab) ?? [];
    const filter = this.filters[tab];
    // Nothing to filter: "No findings.", "No artifacts.", "No records.", "No plan.".
    if (!isFiltered(filter) || countRows(raw) === 0) return raw;
    const p = this.deps.palette;
    // Findings and records are filtered before they are grouped (by thread, by type).
    const nodes = this.grouped.get(tab)?.group((row) => matchesFilter(row, filter)) ?? applyFilter(raw, filter);
    const count = countRows(nodes);
    const head: Node = { key: "filter", kind: "info", title: dim(p, `Filter: ${describeFilter(filter)} · ${count} of ${countRows(raw)} shown`) };
    const empty = count === 0 ? [{ key: "nothing", kind: "info", title: dim(p, tab === "findings" && sameFilter(filter, DEFAULT_FILTERS[tab]) ? "Nothing needs action." : "Nothing matches.") } satisfies Node] : [];
    return [head, ...empty, ...nodes];
  }

  /** The rows of a tab, built when they are first needed or after the files changed. */
  private tree(tab: RowTab): RowTree {
    const tree = this.trees[tab];
    if (this.stale.delete(tab)) {
      this.raw.set(tab, this.build(tab));
      this.refilter.add(tab);
    }
    if (this.refilter.delete(tab)) tree.setNodes(this.shown(tab));
    return tree;
  }

  /** The rows on show: a tab's, or the plan's; none in Plan edits. */
  private current(): RowTree | undefined {
    if (this.tab !== "plan") return this.tree(this.tab);
    return this.plan.mode === "plan" ? this.plan.tree() : undefined;
  }

  private markStale(): void {
    for (const tab of ROW_TABS) this.stale.add(tab);
  }

  refresh(): boolean {
    // `readEvents` returns the same array until the file changes, and a session file has a stamp: nothing to rebuild.
    const eventsSame = readEvents(this.model.dir) === this.model.events;
    if (eventsSame && !this.model.sessions.changed()) return false;
    const model = loadBinderModel(this.deps.storageDir(), this.model.rootId);
    if (!model) return false;
    this.model = model;
    this.plan.setModel(model);
    this.markStale();
    // New rows: a view at the end follows them.
    for (const tab of ROW_TABS) this.viewports.get(tab)?.markRefresh();
    return true;
  }

  invalidate(): void {
    this.plan.invalidate();
    this.markStale();
  }

  title(): string {
    const m = this.model;
    return [m.manifest?.repo_name || "binder", m.branch, m.prNumber !== undefined ? `PR #${m.prNumber}` : undefined].filter(Boolean).join(" · ");
  }

  private label(id: TabId): string {
    const m = this.model;
    switch (id) {
      case "steps":
        return m.stepsTotal > 0 ? `Steps (${m.stepsDone}/${m.stepsTotal})` : "Steps";
      case "findings":
        return `Findings (${m.openFindings})`;
      case "artifacts":
        return `Artifacts (${m.artifactCount})`;
      case "records":
        return `Records (${m.d.records.filter((r) => r.state === "active").length})`;
      default:
        return TAB_LABELS[id];
    }
  }

  /** Whether a tab has nothing in it, also nothing that its default filter hides. */
  private isEmpty(id: TabId): boolean {
    const { d, artifactCount } = this.model;
    const counts: Partial<Record<TabId, number>> = { plan: d.revisions.length, steps: d.steps.length, findings: d.findings.length, artifacts: artifactCount, records: d.records.length };
    return counts[id] === 0;
  }

  /** The search text of the tab on show. */
  private get query(): string {
    return this.tab === "plan" ? this.plan.find.query : this.filters[this.tab].query;
  }

  /** Whether `Esc` has a filter or search to clear on a tab: one that is on and is not the tab's default. */
  private canClear(tab: RowTab): boolean {
    return isFiltered(this.filters[tab]) && !sameFilter(this.filters[tab], DEFAULT_FILTERS[tab]);
  }

  /**
   * The tab labels as the bar draws them, and the columns between them. When they are too wide for the bar, the gaps
   * shrink; when that is not enough, only the current tab keeps its count.
   */
  private tabLabels(): { tabs: { id: TabId; text: string }[]; gap: number } {
    const labels = (counts: boolean) => TAB_IDS.map((id) => ({ id, text: counts || id === this.tab ? this.label(id) : TAB_LABELS[id] }));
    const tabs = labels(true);
    const width = tabs.reduce((sum, t) => sum + visibleWidth(t.text), 1);
    const gap = [2, 1].find((g) => width + g * (tabs.length - 1) <= this.barWidth);
    return gap === undefined ? { tabs: labels(false), gap: 2 } : { tabs, gap };
  }

  bar(width: number): string {
    this.barWidth = width;
    const p = this.deps.palette;
    if (this.mode === "search") {
      const find = this.tab === "plan" ? this.plan.find : undefined;
      const query = this.query;
      const count = find?.active ? dim(p, `  ${find.position ?? "no matches"}`) : "";
      return ` ${p.fg("muted", "Search:")} ${query === "" ? dim(p, "type to search this tab") : query}${p.fg("accent", "▏")}${count}`;
    }
    if (this.mode === "filter") {
      const f = this.filters[this.tab as RowTab];
      const value = (v: string | undefined): string => (v === undefined ? "any" : stateText(v));
      return ` ${p.fg("muted", "Filter:")} type ${p.fg("accent", value(f.type))} · author ${p.fg("accent", value(f.author))} · state ${p.fg("accent", value(f.state))}`;
    }
    const { tabs, gap } = this.tabLabels();
    return ` ${tabs.map((t) => (t.id === this.tab ? p.bold(p.fg("accent", t.text)) : p.fg(this.isEmpty(t.id) ? "dim" : "muted", t.text))).join(" ".repeat(gap))}`;
  }

  clickBar(x: number): void {
    if (this.mode !== "normal") return;
    let at = 1;
    const { tabs, gap } = this.tabLabels();
    for (const { id, text } of tabs) {
      const end = at + visibleWidth(text);
      if (x >= at && x < end) return this.setTab(id);
      at = end + gap;
    }
  }

  render(width: number, height: number): string[] {
    const view = this.viewport();
    const tree = this.current();
    if (!tree) return padLines(view.render(this.plan.lines(width), width, height), height);
    if (this.tab === "plan" && this.plan.find.active) return padLines(this.plan.find.render(tree, view, width, height), height);
    const { lines, focus, reveal, top, images } = tree.render(width);
    let shown = view.render(lines, width, height, focus, reveal, top, images);
    // The view followed new rows to the end: a selection left above it moves to the last row on show.
    if (view.followed && tree.keepInView(view.view.top, view.view.height, "down")) {
      const again = tree.render(width);
      shown = view.render(again.lines, width, height, again.focus, false, false, again.images);
    }
    return padLines(shown, height);
  }

  thumb(): Thumb | undefined {
    return this.viewport().thumb;
  }

  hints(): Hint[] {
    if (this.mode === "search") {
      const plan = this.tab === "plan";
      return [
        { key: "↑↓", label: plan ? "previous / next match" : "move" },
        { key: "Enter", label: "keep" },
        { key: "Esc", label: plan ? "cancel" : "clear" },
      ];
    }
    if (this.mode === "filter") {
      return [
        { key: "t", label: "type" },
        { key: "a", label: "author" },
        { key: "s", label: "state" },
        { key: "c", label: "clear" },
        { key: "Esc", label: "done" },
      ];
    }
    const hints: Hint[] = [];
    const rootId = this.rootId;
    // First, so a narrow footer never cuts them off.
    if (this.deps.nav.canGoBack()) hints.push({ key: "←", label: "back", flash: true });
    if (this.deps.nav.canGoForward()) hints.push({ key: "→", label: "forward" });
    if (this.tab === "plan") {
      if (this.plan.mode === "edits") {
        if (this.plan.revision > 1) hints.push({ key: "-", label: "older" });
        if (this.plan.revision < this.model.d.revisions.length) hints.push({ key: "=", label: "newer" }, { key: "r", label: "reset plan to this" });
        hints.push({ key: "e", label: "editor" });
      } else {
        hints.push({ key: "↑↓", label: "move" });
        const { position } = this.plan.find;
        if (position !== undefined) hints.push({ key: "n", label: `next (${position})` }, { key: "N", label: "previous" });
        const row = this.plan.tree().info()?.row;
        if (row?.openable) hints.push({ key: "Space", label: row.open ? "collapse" : "open" });
        if (this.plan.hasPlan) {
          hints.push({ key: "d", label: "plan edits" });
          hints.push({ key: "e", label: "editor" });
        }
        if (this.deps.actions.hasPendingPlan(rootId)) hints.push({ key: "R", label: "read file" });
        hints.push({ key: "l", label: "binders" });
      }
    } else {
      hints.push({ key: "↑↓", label: "move" });
      const info = this.current()!.info();
      if (info) {
        const { row, node } = info;
        if (row.kind === "more") hints.push({ key: "Enter", label: "show all" });
        else if (node?.link) {
          const link = node.link;
          if (link.type === "file") hints.push({ key: "Enter", label: "open in editor" }, { key: "y", label: "copy path" }, { key: "r", label: "reveal" });
          else if (link.type === "url") hints.push({ key: "Enter", label: "open link" });
          else hints.push({ key: "Enter", label: `go to ${node.linkLabel ?? "target"}` });
        } else {
          if (row.openable) hints.push({ key: "Space", label: row.open ? "collapse" : (node?.openLabel ?? "open") });
          if (node?.kind === "artifact") {
            if (node.edit) hints.push({ key: "e", label: "editor" });
            hints.push({ key: "o", label: "open" }, { key: "r", label: "reveal" }, { key: "y", label: "copy path" });
          } else if (node?.kind === "entry") {
            hints.push({ key: "e", label: "editor" });
            if (this.tab === "timeline") hints.push({ key: "t", label: this.telemetry ? "hide telemetry" : "telemetry" });
            hints.push({ key: "l", label: "binders" });
          }
        }
        if (info.hasParent) hints.push({ key: "p", label: "parent" });
      } else {
        hints.push({ key: "l", label: "binders" });
      }
      if (this.tab === "steps" && this.deps.actions.hasPendingPlan(rootId)) hints.push({ key: "R", label: "read file" });
    }
    if (this.tab === "plan" && this.plan.mode === "edits") hints.push({ key: "Esc", label: "close" });
    else if (this.tab === "plan" && this.plan.find.active) hints.push({ key: "Esc", label: "clear search" });
    else if (this.tab !== "plan" && this.canClear(this.tab)) hints.push({ key: "Esc", label: "clear filter" });
    return hints;
  }

  /** Shows a tab. The places of `←` back stay. */
  private setTab(tab: TabId): void {
    if (tab !== "plan" && this.tab === "plan") this.plan.back();
    this.tab = tab;
    this.deps.lastTabs.set(this.rootId, tab);
    // A search or filter row belongs to the tab it was started on (a click can follow a link out of it).
    this.mode = "normal";
  }

  private switchTab(index: number): void {
    this.setTab(TAB_IDS[(index + TAB_IDS.length) % TAB_IDS.length]!);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Links

  /** The place on show, for `←` back and `→` forward: the tab and the selected row, or Plan edits at its revision. */
  place(): Back {
    if (this.tab === "plan") return { rootId: this.rootId, tab: "plan", ...(this.plan.mode === "edits" ? { planRevision: this.plan.revision } : {}) };
    return { rootId: this.rootId, tab: this.tab, key: this.tree(this.tab).selected };
  }

  /** The step run (an index in `d.steps`) a link means: the one it names, else the current step with that number. */
  private stepRef(target: Extract<LinkTarget, { type: "step" }>): string | undefined {
    const { steps, currentSteps } = this.model.d;
    const run = (target.run !== undefined ? steps[target.run] : undefined) ?? currentSteps.find((s) => s.n === target.n) ?? steps.findLast((s) => s.n === target.n);
    return run ? `step:${steps.indexOf(run)}` : undefined;
  }

  /** Follows the selected link. */
  private follow(target: LinkTarget, node: Node): void {
    const nav = this.deps.nav;
    const origin = this.place();
    switch (target.type) {
      case "file":
        return node.edit ? this.deps.actions.editFile(node.edit.path, node.edit.line) : undefined;
      case "url":
        return this.deps.actions.openUrl(target.url);
      case "plan-edits":
        if (!this.plan.showEdits(target.revision)) return nav.note("That plan revision was not found.");
        this.setTab("plan");
        this.viewport("plan-edits").scroll.scrollToStart();
        nav.pushBack(origin);
        return;
      case "binder":
        if (target.rootId === this.rootId) return void this.goToEvent(target.id, origin);
        if (nav.jumpBinder(target.rootId, target.id)) nav.pushBack(origin);
        return;
      case "step": {
        const ref = this.stepRef(target);
        if (ref === undefined) return nav.note("That step is not in the plan.");
        return this.goTo("steps", ref, origin);
      }
      case "event":
        return this.goToEvent(target.id, origin);
      case "message":
        return this.goTo("timeline", `msg:${target.id}`, origin);
      case "session": {
        if (target.missing) return nav.note(this.model.sessions.byId.get(target.session)?.data ? "That message or tool call is not shown in telemetry." : "The session file is missing.");
        this.telemetry = true;
        this.markStale();
        return this.goTo("timeline", telemetryRef(target.session, target.entry), origin, true, "Telemetry on");
      }
    }
  }

  /** An event: in the current tab when it shows it, else in its own tab (a finding: Findings; a record: Records; anything else: Timeline). */
  private goToEvent(id: string | undefined, origin: Back | undefined): void {
    if (id === undefined) return;
    const view = this.model.d.byId.get(id);
    const ref = `event:${view?.kind === "finding" ? view.id : id}`;
    const here = this.tab !== "plan" && this.tree(this.tab).find(ref) ? this.tab : undefined;
    const own = view?.kind === "finding" ? "findings" : view?.kind === "record" ? "records" : "timeline";
    this.goTo(here ?? own, ref, origin);
  }

  private goTo(tab: RowTab, ref: string, origin: Back | undefined, openIt = true, note?: string): void {
    const nav = this.deps.nav;
    const before = this.filters[tab];
    let cleared = false;
    if (isFiltered(before) && !this.tree(tab).find(ref)) {
      // Hidden by a filter or the search: clear it.
      this.filters[tab] = NO_FILTER;
      this.refilter.add(tab);
      cleared = true;
    }
    if (!this.tree(tab).reveal(ref, openIt)) {
      if (cleared) {
        this.filters[tab] = before;
        this.refilter.add(tab);
      }
      return nav.note("That item is not shown.");
    }
    this.setTab(tab);
    if (origin) nav.pushBack(origin);
    const notes = [cleared ? "Filter cleared" : undefined, note].filter((x) => x !== undefined);
    if (notes.length > 0) nav.note(notes.join(" · "));
  }

  /** `t`: show or hide the telemetry under the Timeline entries. */
  private toggleTelemetry(): void {
    this.telemetry = !this.telemetry;
    this.stale.add("timeline");
    const missing = this.model.sessions.missing.length;
    this.deps.nav.note(this.telemetry ? `Telemetry on${missing > 0 ? ` · ${missing} session file${missing === 1 ? "" : "s"} missing` : ""}` : "Telemetry off");
  }

  /** Arriving from a link in another binder: the Timeline, with the event selected. */
  arrive(event: string | undefined): void {
    this.setTab("timeline");
    // Like any jump: a search or filter that hides the event is cleared.
    if (event !== undefined) this.goTo("timeline", `event:${event}`, undefined, false);
  }

  /** `←` back or `→` forward to a place. A row that is gone gives way to the item it was in. */
  restore(place: Back): void {
    this.setTab(place.tab as TabId);
    if (this.tab !== "plan") return this.tree(this.tab).select(place.key);
    if (place.planRevision === undefined) this.plan.back();
    else if (this.plan.showEdits(place.planRevision)) this.viewport("plan-edits").scroll.scrollToStart();
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Keys

  handleInput(data: string): void {
    if (this.mode === "search") return this.searchKey(data);
    if (this.mode === "filter") return this.filterKey(data);
    const kb = this.deps.keybindings;
    const nav = this.deps.nav;
    const at = TAB_IDS.indexOf(this.tab);
    const char = printable(data);

    if (matchesKey(data, "tab")) return this.switchTab(at + 1);
    if (matchesKey(data, "shift+tab")) return this.switchTab(at - 1);
    const digit = char !== undefined && /^[1-6]$/.test(char) ? Number(char) : undefined;
    if (digit !== undefined) return this.switchTab(digit - 1);
    if (matchesKey(data, "left")) return void nav.goBack();
    if (matchesKey(data, "right")) return void nav.goForward();
    if (kb.matches(data, "tui.select.cancel") || char === "q") {
      if (this.tab === "plan" && this.plan.back()) return;
      if (this.tab === "plan" && this.plan.find.active) return this.plan.find.clear();
      if (this.tab !== "plan" && this.canClear(this.tab)) {
        this.filters[this.tab] = DEFAULT_FILTERS[this.tab];
        this.refilter.add(this.tab);
        return;
      }
      return nav.close();
    }
    if (char === "l") return nav.openList();
    if (char === "R") return this.readPlan();
    const scrolled = this.viewport().handleKey(data, kb);
    const tree = this.current();
    if (!tree) return this.editsKey(data, char, scrolled !== undefined);
    if (scrolled) return this.followView(tree, scrolled);
    if (this.tab === "plan" && this.planKey(char)) return;

    if (kb.matches(data, "tui.select.up")) tree.move(-1);
    else if (kb.matches(data, "tui.select.down")) tree.move(1);
    else if (char === "[") tree.sibling(-1);
    else if (char === "]") tree.sibling(1);
    else if (char === "p") tree.parent();
    else if (char === "/") {
      this.mode = "search";
      if (this.tab === "plan") this.plan.find.start(tree, this.viewport());
    }
    else if (char === "f" && this.tab !== "plan") this.mode = "filter";
    else if (char === "e") this.edit(tree);
    else if (char === "t" && this.tab === "timeline") this.toggleTelemetry();
    else if (matchesKey(data, "space")) tree.toggle();
    else if (char === "o" || char === "r" || char === "y") this.fileKey(tree, char);
    else if (kb.matches(data, "tui.select.confirm")) {
      const result = tree.activate();
      if (result.kind === "link") this.follow(result.target, result.node);
    }
  }

  /** After the view scrolled: the selection follows it, so it is never left on a row you can't see. */
  private followView(tree: RowTree, scrolled: ScrollKey): void {
    if (scrolled === "top") tree.selectFirst();
    else if (scrolled === "bottom") tree.selectLast();
    else tree.keepInView(this.viewport().view.top, this.viewport().view.height, scrolled);
  }

  /**
   * Keys while typing a search: letters go into it, `Enter` keeps it, `Esc` clears it. In the plan, `↑` and `↓` go to
   * the previous and next match, and `Esc` also goes back to where the search started.
   */
  private searchKey(data: string): void {
    const kb = this.deps.keybindings;
    const tab = this.tab;
    const tree = this.current()!;
    const find = tab === "plan" ? this.plan.find : undefined;
    const change = (query: string): void => {
      if (tab === "plan") return this.plan.find.type(query, tree);
      this.filters[tab] = { ...this.filters[tab], query };
      this.refilter.add(tab);
    };
    if (kb.matches(data, "tui.select.cancel")) {
      if (find) find.cancel(tree, this.viewport());
      else change("");
      this.mode = "normal";
    } else if (kb.matches(data, "tui.select.confirm")) {
      find?.keep();
      this.mode = "normal";
    } else if (kb.matches(data, "tui.select.up")) (find ?? tree).move(-1);
    else if (kb.matches(data, "tui.select.down")) (find ?? tree).move(1);
    else if (matchesKey(data, "backspace")) change([...this.query].slice(0, -1).join(""));
    else {
      // Letters are the search, so only chords and the page keys scroll.
      const scrolled = this.viewport().handleKey(data, kb, true);
      if (scrolled) return this.followView(tree, scrolled);
      const text = typedText(data);
      if (text !== undefined) change(this.query + text);
    }
  }

  /** Keys in the filter row: `t`, `a` and `s` change a filter, `c` clears them all. */
  private filterKey(data: string): void {
    const kb = this.deps.keybindings;
    const tab = this.tab as RowTab;
    const char = printable(data);
    const f = this.filters[tab];
    const options = facetOptions(this.raw.get(tab) ?? []);
    const set = (next: Filter): void => {
      this.filters[tab] = next;
      this.refilter.add(tab);
    };
    if (kb.matches(data, "tui.select.cancel") || kb.matches(data, "tui.select.confirm") || char === "f" || char === "q") this.mode = "normal";
    else if (kb.matches(data, "tui.select.up")) this.tree(tab).move(-1);
    else if (kb.matches(data, "tui.select.down")) this.tree(tab).move(1);
    else if (char === "t") set({ ...f, type: cycle([undefined, ...options.type], f.type) });
    else if (char === "a") set({ ...f, author: cycle([undefined, ...options.author], f.author) });
    else if (char === "s") set({ ...f, state: cycle([...(tab === "findings" ? [NEEDS_ACTION] : []), undefined, ...options.state], f.state) });
    else if (char === "c") set(NO_FILTER);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The editor, the file manager and the clipboard

  /** `e`: what the selected item is. */
  private edit(tree: RowTree): void {
    const { actions } = this.deps;
    const row = tree.selectedRow();
    // The `▸ N more lines` row stands for the body of its item.
    const node = row?.kind === "more" ? tree.rows().find((r) => r.key === row.parentKey)?.node : row?.node;
    // The step rows, and the rows around them, stand for the plan; the history of a step is entries.
    const isStep = !row || !node || node.key.startsWith("step:") || node.key === "earlier";
    if (this.tab === "steps" && isStep) return this.editPlan();
    if (!node || node.kind === "day" || node.kind === "info" || node.kind === "binder") return;
    if (node.edit) return actions.editFile(node.edit.path, node.edit.line);
    if (node.kind === "artifact") return this.deps.nav.note("An image: press `o` to open it.");
    if (node.kind === "link") return;
    actions.editText(this.rootId, `entry-${node.key}.md`, bodyOf(node));
  }

  /** `e` on the Plan tab (and over the steps): the plan with its steps as one document, or the diff that Plan edits shows. */
  private editPlan(): void {
    const { actions, nav } = this.deps;
    if (this.tab === "plan" && this.plan.mode === "edits") return actions.editText(this.rootId, `plan-edits-revision-${this.plan.revision}.diff`, this.plan.editsText());
    const latest = this.plan.latest;
    if (!latest) return nav.note("No plan.");
    nav.track(actions.editPlan({ rootId: this.rootId, text: toDoc(latest.markdown, latest.steps), revision: latest.revision }));
  }

  /** `R`: the plan file again. */
  private readPlan(): void {
    const { actions, nav } = this.deps;
    if (actions.hasPendingPlan(this.rootId)) nav.track(actions.readPlan(this.rootId));
  }

  /** `r` and `y` on a file (an artifact or a `→ file:line` link); `o` only on an artifact: a path that an agent wrote is not handed to the OS opener. */
  private fileKey(tree: RowTree, key: "o" | "r" | "y"): void {
    const node = tree.selectedRow()?.node;
    const file = node?.file;
    if (!file || (key === "o" && node.kind !== "artifact")) return;
    const { actions } = this.deps;
    if (key === "o") actions.open(file.path);
    else if (key === "r") actions.reveal(file.path);
    else actions.copy(file.path);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Mouse

  wheel(delta: number): void {
    const lines = Math.round(delta) || Math.sign(delta);
    if (lines === 0) return;
    const view = this.viewport();
    view.scroll.scrollBy(lines);
    this.current()?.keepInView(view.view.top, view.view.height, lines < 0 ? "up" : "down");
  }

  clickBody(y: number): void {
    const tree = this.current();
    if (!tree) return;
    const hit = tree.hitAt(this.viewport().view.top + y);
    if (!hit) return;
    tree.select(hit.key);
    if (hit.activate) {
      const result = tree.activate();
      if (result.kind === "link") this.follow(result.target, result.node);
    }
  }

  /** The keys of the plan rows that the other tabs don't have: `d` Plan edits, `e` the plan in the editor, `n` / `N` next and previous match. True when handled. */
  private planKey(char: string | undefined): boolean {
    if (char === "d") {
      if (this.plan.showEdits()) this.viewport().scroll.scrollToStart();
    } else if (char === "e") this.editPlan();
    else if ((char === "n" || char === "N") && this.plan.find.active) this.plan.find.move(char === "n" ? 1 : -1);
    else return false;
    return true;
  }

  /** Plan edits: scroll, `-` / `=` older and newer revision, `r` reset the plan to the revision on show, `e` the diff in the editor. */
  private editsKey(data: string, char: string | undefined, scrolled: boolean): void {
    if (scrolled) return;
    const kb = this.deps.keybindings;
    const view = this.viewport();
    if (kb.matches(data, "tui.select.up")) view.scroll.scrollBy(-1);
    else if (kb.matches(data, "tui.select.down")) view.scroll.scrollBy(1);
    else if (char === "e") this.editPlan();
    else if (char === "r") this.resetPlan();
    else if (char === "-" || char === "=") {
      this.plan.step(char === "-" ? -1 : 1);
      view.scroll.scrollToStart();
    }
  }

  /** `r` in Plan edits: after a confirmation, the revision on show becomes the next revision; the Plan tab shows it. */
  private resetPlan(): void {
    const rev = this.model.d.revisions[this.plan.revision - 1];
    if (!rev || rev.revision === this.model.d.revisions.length) return;
    this.deps.nav.track(
      this.deps.actions.resetPlan(this.rootId, rev).then((done) => {
        if (done) this.plan.back();
      }),
    );
  }
}
