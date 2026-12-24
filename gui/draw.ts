import ui from "@opencode/ui";
import { TABS } from "./api.ts";
import type { Tab } from "./api.ts";
import type { Color, Item, Row, Span } from "./rows.ts";
import type { SessionPanel } from "./state.ts";

/** How the desktop panel looks. What it shows comes from the server part, by way of `state.ts`. */

/** What a press does outside of the panel's own state. */
export interface Outside {
  /** Follows a link: in the panel, in the app, or in the browser. */
  open(item: Item): void;
  /** Shows a file in the system's file manager; undefined when the server is on another machine. */
  reveal: ((path: string) => void) | undefined;
  copy(path: string): void;
}

const COLORS: Record<Color, ui.Token> = {
  accent: "accent",
  success: "status-success",
  warning: "status-warning",
  error: "status-danger",
  muted: "text-weak",
  dim: "text-weaker",
  mdLink: "text-interactive",
  mdHeading: "markdown-heading",
};
const TITLES: Record<Tab, string> = { timeline: "Timeline", plan: "Plan", steps: "Steps", findings: "Findings", records: "Records", artifacts: "Artifacts" };

/** The key of the area around the rows. */
const LIST = "pb-rows";
const EDGE = 12;
const INDENT = 16;

const segments = (spans: readonly Span[]): ui.RichSegment[] => spans.map((s) => ({ text: s.text, color: s.color ? COLORS[s.color] : "text-strong", ...(s.bold ? { bold: true } : {}) }));

/** `version` changes with everything that the state holds. */
export function drawPanel(view: View, panel: SessionPanel<Editor>, props: PanelProps, version: string, outside: Outside): UiNode {
  const memo = `${version}:${props.width}`;
  // Not in a memo: the text fields, which must be drawn again when they take the keyboard, and the list, which in a memo doesn't scroll to a row.
  return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
    view.Memo("head", memo, () => head(view, panel)),
    panel.editing ? undefined : ui.row({ w: "full", px: EDGE, py: 6 }, [searchField(panel)]),
    view.Memo("messages", memo, () => messages(view, panel)),
    panel.editing ? editor(view, panel, memo) : rows(view, panel, memo, outside),
  ]);
}

function head(view: View, panel: SessionPanel<Editor>): UiNode {
  const { binder, draft } = panel;
  const title = panel.view === "list" ? "All binders" : (binder?.title ?? "Binder");
  return ui.col({ w: "full" }, [
    ui.row({ w: "full", px: EDGE, pt: 8, pb: 4, gap: 8, align: "center" }, [
      panel.away ? ui.iconButton({ key: "pb-own", icon: "arrow-left", label: "This session's binder", help: "This session's binder", variant: "ghost", size: "small", onPress: view.Handler(() => void panel.showOwn()) }) : undefined,
      ui.text(title, { grow: 1, shrink: true, minW: 0, weight: "semibold", color: "text-strong", truncate: true, role: "heading" }),
      panel.canEdit && !draft ? ui.button({ key: "pb-edit", text: "Edit", icon: "edit", size: "small", variant: "ghost", onPress: view.Handler(() => void panel.edit()) }) : undefined,
      draft && !panel.editing ? ui.button({ key: "pb-draft", text: "Unsaved plan", size: "small", variant: "ghost", onPress: view.Handler(() => void toDraft(panel)) }) : undefined,
      panel.view === "list" ? undefined : ui.button({ key: "pb-list", text: "All binders", size: "small", variant: "ghost", onPress: view.Handler(() => void panel.showList()) }),
    ]),
    binder && panel.view === "binder"
      ? ui.row({ key: "pb-tabs-row", w: "full", scrollX: true, px: EDGE }, [
          ui.tabs({
            key: "pb-tabs",
            size: "small",
            value: panel.tab,
            items: TABS.map((id) => ({ id, label: TITLES[id], ...(binder.counts[id] ? { badge: binder.counts[id] } : {}) })),
            onChange: view.Handler((event) => panel.showTab((event.value ?? "timeline") as Tab)),
          }),
        ])
      : undefined,
  ]);
}

async function toDraft(panel: SessionPanel<Editor>): Promise<void> {
  if (panel.away) await panel.showOwn();
  panel.showTab("plan");
  panel.draft?.field.Focus();
}

const searchField = (panel: SessionPanel<Editor>): UiNode =>
  ui.field({
    key: "pb-search",
    editor: panel.searchField,
    icon: "magnifying-glass",
    size: "small",
    w: "full",
    placeholder: panel.view === "list" ? "Search binders" : `Search ${TITLES[panel.tab]}`,
    label: "Search",
    clearable: panel.searchField.Text() !== "",
    keys: ["Escape"],
  });

/** Everything that is not a row: loading, problems, and what the last action did. */
function messages(view: View, panel: SessionPanel<Editor>): UiNode | undefined {
  const line = (text: string, color: ui.Token): UiNode => ui.text(text, { color, wrap: true, selectable: true, role: "status" });
  const lines: (UiNode | undefined)[] = [
    panel.problem ? line(panel.problem, "status-danger") : undefined,
    panel.status === "loading" && !panel.problem ? line("Loading…", "text-weak") : undefined,
    panel.status === "missing" ? line(panel.away ? "That binder was not found." : "This session has no binder yet. It gets one when the agent writes a plan, a finding or a record.", "text-weak") : undefined,
    panel.note ? line(panel.note, "text-weak") : undefined,
  ];
  return lines.some((l) => l) ? ui.col({ key: "pb-messages", w: "full", px: EDGE, py: 6, gap: 4 }, lines) : undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rows

function rows(view: View, panel: SessionPanel<Editor>, version: string, outside: Outside): UiNode {
  const list = panel.rows();
  const { place, scrollTo } = panel;
  const items = ui.virtualList({
    // Each place has its own scroll position.
    key: `${LIST}:${place}`,
    w: "full",
    grow: 1,
    shrink: true,
    minH: 0,
    count: list.length,
    estimatedRowHeight: 28,
    version,
    rowKey: (i) => list[i]?.key ?? String(i),
    renderRow: (i) => (list[i] ? row(view, panel, list[i], outside) : ui.box({})),
    onVisibleRows: view.Handler(({ first, last }) => panel.seen(place, first ?? 0, last ?? 0)),
    ...(scrollTo !== undefined ? { scrollToIndex: scrollTo } : {}),
  });
  return ui.col({ key: LIST, w: "full", grow: 1, shrink: true, minH: 0, focusable: true }, [items]);
}

function row(view: View, panel: SessionPanel<Editor>, r: Row, outside: Outside): UiNode {
  const { item } = r;
  const left = EDGE + r.depth * INDENT;
  if (item.kind === "heading") return ui.row({ key: r.key, w: "full", pl: left, pr: EDGE, pt: 10, pb: 4 }, [ui.rich(segments(item.title), { size: 12, truncate: true })]);
  const press = item.target ? () => outside.open(item) : r.openable ? () => panel.toggle(r.key) : undefined;
  return ui.col({ key: r.key, w: "full" }, [
    ui.frame(
      {
        direction: "row",
        key: `${r.key}:title`,
        w: "full",
        pl: left,
        pr: EDGE,
        py: 5,
        gap: 6,
        align: r.open ? "start" : "center",
        selected: panel.marked === r.key,
        ...(press ? { hover: "surface-hover", press: "surface-press", role: item.target ? ("link" as const) : ("button" as const), onPress: view.Handler(press) } : {}),
        // A link that leaves with its tab hands the keyboard to the list, else the app gives it to the search field. Not to the row that
        // the link led to: one that is far down is not drawn yet.
        ...(item.target ? { focusReturn: LIST } : {}),
      },
      [
        r.openable ? ui.icon(r.open ? "chevron-down" : "chevron-right", { size: 14, color: "icon-weak" }) : ui.box({ w: 14 }),
        ui.rich(segments(item.title), { grow: 1, shrink: true, minW: 0, ...(r.open ? { wrap: true } : { truncate: true }) }),
        item.right ? ui.rich(segments(item.right), { noWrap: true, size: 12 }) : undefined,
      ],
    ),
    r.open ? inside(view, panel, r, left + 20, outside) : undefined,
  ]);
}

function inside(view: View, panel: SessionPanel<Editor>, r: Row, left: number, outside: Outside): UiNode {
  const { item } = r;
  const lines = item.lines ?? (item.artifact ? (panel.previews.get(r.key) ?? ["…"]) : undefined);
  const { file } = item;
  return ui.col({ w: "full", pl: left, pr: EDGE, pb: 8, gap: 6 }, [
    item.meta ? ui.text(item.meta, { size: 12, color: "text-weaker", wrap: true, selectable: true }) : undefined,
    item.body ? ui.markdown({ source: item.body, size: "normal", w: "full" }) : undefined,
    lines ? ui.text(lines.join("\n"), { mono: true, size: 12, color: "text-weak", wrap: true, selectable: true }) : undefined,
    item.artifact && file
      ? ui.row({ gap: 6 }, [
          outside.reveal ? ui.button({ key: `${r.key}:reveal`, text: "Show in folder", size: "small", variant: "outline", onPress: view.Handler(() => outside.reveal!(file.path)) }) : undefined,
          ui.button({ key: `${r.key}:copy`, text: "Copy path", size: "small", variant: "outline", onPress: view.Handler(() => outside.copy(file.path)) }),
        ])
      : undefined,
  ]);
}

// ---------------------------------------------------------------------------------------------------------------------
// The plan editor

function editor(view: View, panel: SessionPanel<Editor>, memo: string): UiNode {
  const draft = panel.draft!;
  return ui.col({ key: "pb-editor", w: "full", grow: 1, shrink: true, minH: 0 }, [
    view.Memo("editor-bar", memo, () =>
      ui.col({ w: "full", px: EDGE, py: 6, gap: 6 }, [
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.button({ key: "pb-save", text: "Save", size: "small", variant: "primary", loading: draft.saving, onPress: view.Handler(() => void panel.save()) }),
          ui.button({ key: "pb-cancel", text: "Cancel", size: "small", variant: "ghost", disabled: draft.saving, onPress: view.Handler(() => void panel.cancel()) }),
          ui.text("Keep the marker line above each step. The line after it is the title.", { grow: 1, shrink: true, minW: 0, size: 12, color: "text-weaker", truncate: true }),
        ]),
        draft.problem ? ui.text(draft.problem, { key: "pb-problem", color: "status-danger", wrap: true, selectable: true, role: "alert" }) : undefined,
      ]),
    ),
    ui.field({ key: "pb-plan", editor: draft.field, multiline: true, mono: true, lineNumbers: true, w: "full", grow: 1, shrink: true, minH: 0, label: "Plan document", readOnly: draft.saving, invalid: draft.problem !== undefined, keys: ["Mod+S", "Mod+Enter"] }),
  ]);
}
