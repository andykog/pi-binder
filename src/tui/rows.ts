import { stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { dim } from "./style.ts";
import type { Palette } from "./style.ts";

/**
 * A generic list of rows with open and collapsed items, one selection and keyboard navigation.
 * Tabs build a tree of `Node`s (already styled text); `RowTree` lays it out for a width and moves the selection.
 */

/** Where a link row goes on `Enter`. */
export type LinkTarget =
  | { type: "file"; file: string; line: number | undefined }
  /** `run`: the index in `Derived.steps` of the step as it was (an earlier step after a reset); the current step of `n` without it. */
  | { type: "step"; n: number; run?: number }
  | { type: "event"; id: string }
  | { type: "plan-edits"; revision: number }
  /** `id`: the event to select in that binder (the plan revision that was copied). */
  | { type: "binder"; rootId: string; id?: string }
  | { type: "url"; url: string }
  /** A user message of the session files (the Timeline entry that shows it), by entry id. */
  | { type: "message"; id: string }
  /** `session:<id>#<entry>`: a message or tool call of a session. `missing`: the session file or the entry is not there. */
  | { type: "session"; session: string; entry: string; missing: boolean };

/** Lines made for a width (a preview), and where an inline image of several lines sits in them. */
export interface Preview {
  lines: string[];
  /** The line range of the image (end exclusive): shown only when all of it is on screen. */
  image?: { start: number; end: number };
}

/** Open content: Markdown, lines that are styled already, or a preview made for a width. */
export type Body = { markdown: string } | { lines: string[] } | { render: (width: number) => Preview };

/** The facts of a row that the filters compare: all plain text. */
export interface Facet {
  /** `finding`, `comment`, `check`, `plan`, `update`, `step`, `artifact`, or the type of a record. */
  type?: string | undefined;
  /** `human`, `agent` or `bot`. */
  author?: string | undefined;
  /** `open`, `done`, `pass`, ... */
  state?: string | undefined;
}

export interface Node {
  /** Unique in the tree and stable across refreshes: the selection and the open state follow it. */
  key: string;
  kind: "entry" | "link" | "artifact" | "day" | "info" | "binder";
  /** Default true. */
  selectable?: boolean;
  /** One cell wide, styled. Empty: no icon column. */
  icon?: string;
  /** One line, styled. Cut short when collapsed, wrapped when open. */
  title: string;
  /** Replaces the title while open (a step's collapsed row has columns that its meta line shows when open). */
  openTitle?: string;
  /** What a link to this row finds it by: `event:<id>`, `step:<run>`. */
  ref?: string;
  /** Right-aligned, before the badge (collapsed only). */
  author?: string;
  /** At the right edge (collapsed only). */
  badge?: string;
  /** Dim marker before the author, for example `❏ 2` (collapsed only). */
  trail?: string;
  /** The dim line under an open title: time, author, badges, head. */
  meta?: string;
  body?: Body;
  /** Shown when open: links, history. */
  children?: Node[];
  /** Show only the last N children, behind a `▸ N earlier` row (threads and step history: 8). Counts the children with `thread`, or all of them when none has it. */
  tail?: number;
  /** A child that belongs to the thread that `tail` caps (the links and artifacts of an item stay). */
  thread?: boolean;
  /** Shown always, under the row: artifacts in the Timeline. */
  attached?: Node[];
  /** Force the marker on (artifacts always have something to show). */
  openable?: boolean;
  /** `false`: no `▸` / `▾` although the row opens (the Artifacts tab has no markers). */
  marker?: boolean;
  /** The footer label of `Enter` while closed (`preview`, `first lines`); default `open`. */
  openLabel?: string;
  link?: LinkTarget;
  /** What the link points at, for the footer: `finding`, `step`, ... */
  linkLabel?: string;
  /** `e` opens this file at the line: a finding's `file`, a `→ file:line` link, a text artifact. Absolute path. */
  edit?: { path: string; line?: number | undefined };
  /** The file that `o`, `r` and `y` act on: an artifact, a `→ file:line` link. Absolute path. */
  file?: { path: string; image?: boolean };
  /** What the type, author and state filters look at (several for a group: it matches when any does). */
  facet?: Facet | Facet[];
  /** Replaces the whole row line (the binder list). */
  render?: (width: number) => string;
}

/** Rows that a tab shows in groups, built once: `group` arranges the ones that a filter keeps. */
export interface GroupedRows {
  group(keep?: (row: Node) => boolean): Node[];
}

export interface LayoutEnv {
  palette: Palette;
  /** Markdown as lines for a width. */
  markdown: (text: string, width: number) => string[];
  /** Lines of an open body before `▸ N more lines`. Default 12. */
  bodyLimit?: number;
  /** Draw the `│` line left of open content. Default true. `false`: no line, the content starts at the icon column. */
  rail?: boolean;
}

/** One selectable row, or a block of open content, with its screen lines (without the selection gutter). */
export interface LRow {
  key: string;
  parentKey: string | undefined;
  depth: number;
  selectable: boolean;
  kind: "head" | "content" | "more" | "day";
  node: Node | undefined;
  open: boolean;
  openable: boolean;
  /** The lines of an image inside a content row (end exclusive), and the line that takes their place when it is cut off. */
  image?: { start: number; end: number; blank: string };
  /** For `more` rows: the key to add to `expanded` on `Enter`. */
  expandKey?: string;
  lines: string[];
}

export type Activation =
  | { kind: "none" }
  | { kind: "toggled"; open: boolean }
  | { kind: "expanded" }
  | { kind: "link"; target: LinkTarget; node: Node };

export const GUTTER = 2;
const BODY_LIMIT = 12;

/** The children that `tail` caps: the ones flagged `thread`, or all of them when none is. */
const counted = (node: Node): Node[] => {
  const children = node.children ?? [];
  return children.some((c) => c.thread) ? children.filter((c) => c.thread) : children;
};

export const isOpenable = (node: Node): boolean => node.openable ?? (node.body !== undefined || (node.children?.length ?? 0) > 0);

const barPrefix = (p: Palette, bars: readonly boolean[]): string => bars.map((open) => (open ? dim(p, "│ ") : "  ")).join("");

function headLines(node: Node, bars: readonly boolean[], open: boolean, openable: boolean, w: number, p: Palette): string[] {
  if (node.render) return [node.render(w)];
  const prefix = barPrefix(p, bars);
  if (node.kind === "day" || node.kind === "info") return [prefix + node.title];
  const isLink = node.kind === "link";
  const marked = openable && node.marker !== false;
  // An empty icon takes no cell: a group row such as `▾ Earlier steps`.
  const lead = isLink ? `${node.icon ?? dim(p, "→")} ` : `${marked ? dim(p, open ? "▾" : "▸") : " "} ${node.icon === "" ? "" : `${node.icon ?? " "} `}`;
  const leadWidth = visibleWidth(lead);
  const avail = Math.max(1, w - visibleWidth(prefix) - leadWidth);

  if (open && !isLink) {
    // The full title, wrapped at the title column; author and badges moved to the meta line.
    const wrapped = wrapTextWithAnsi(node.openTitle ?? node.title, Math.max(1, avail - 1));
    return (wrapped.length > 0 ? wrapped : [""]).map((text, i) => prefix + (i === 0 ? lead : " ".repeat(leadWidth)) + text);
  }

  const withAuthor = [node.trail, node.author, node.badge].filter((x): x is string => !!x);
  let right = withAuthor.join("  ");
  // On a narrow screen the author goes first.
  if (node.author && avail - 1 - visibleWidth(right) - 2 < 12) right = [node.trail, node.badge].filter((x): x is string => !!x).join("  ");
  const rightWidth = visibleWidth(right);
  const room = Math.max(1, right ? avail - 1 - rightWidth - 2 : avail - 1);
  const title = truncateToWidth(node.title, room, "…");
  const gap = right ? Math.max(1, avail - 1 - visibleWidth(title) - rightWidth) : 0;
  return [prefix + lead + title + " ".repeat(gap) + right];
}

/** The rows of `nodes` for a width (without the selection gutter). */
function layout(nodes: readonly Node[], open: ReadonlySet<string>, expanded: ReadonlySet<string>, w: number, env: LayoutEnv): LRow[] {
  const rows: LRow[] = [];
  const p = env.palette;
  const limit = env.bodyLimit ?? BODY_LIMIT;

  // Every line is cut to the width here, once per layout, so that `render` need not look at them again.
  const fit = (line: string): string => truncateToWidth(line, w);

  const emit = (node: Node, depth: number, bars: boolean[], parentKey: string | undefined): void => {
    const openable = isOpenable(node);
    const isOpen = openable && open.has(node.key);
    const selectable = node.selectable ?? (node.kind !== "day" && node.kind !== "info");
    rows.push({
      key: node.key,
      parentKey,
      depth,
      selectable,
      kind: node.kind === "day" ? "day" : "head",
      node,
      open: isOpen,
      openable,
      lines: headLines(node, bars, isOpen, openable, w, p).map(fit),
    });

    if (isOpen) {
      const inner = [...bars, true];
      // The marker and its space are 2 cells.
      const prefix = env.rail === false ? " ".repeat(visibleWidth(barPrefix(p, bars)) + 2) : barPrefix(p, inner);
      const cw = Math.max(1, w - visibleWidth(prefix));
      if (node.body) {
        const body = node.body;
        const preview: Preview | undefined = "render" in body ? body.render(cw) : undefined;
        let lines: string[] = preview ? preview.lines : "markdown" in body ? env.markdown(body.markdown, cw) : "lines" in body ? body.lines : [];
        // Trailing blank lines go, except in a preview made for the width: an image is a few lines that look blank.
        if (!preview) while (lines.length > 0 && stripTerminalSequences(lines.at(-1)!).trim() === "") lines = lines.slice(0, -1);
        const hidden = !expanded.has(`${node.key}#body`) && lines.length > limit ? lines.length - limit : 0;
        let shown = hidden > 0 ? lines.slice(0, limit) : lines;
        // An image that the limit cuts would draw over the rows below: leave it out.
        const image = preview?.image;
        const cut = image !== undefined && image.end > shown.length;
        if (cut) shown = shown.map((l, i) => (i >= image.start ? "" : l));
        if (shown.length > 0) {
          rows.push({
            key: `${node.key}#body`,
            parentKey: node.key,
            depth: depth + 1,
            selectable: false,
            kind: "content",
            node: undefined,
            open: false,
            openable: false,
            ...(image && !cut ? { image: { ...image, blank: prefix } } : {}),
            lines: shown.map((l) => prefix + truncateToWidth(l, cw)),
          });
        }
        if (hidden > 0) {
          rows.push({ key: `${node.key}#more`, parentKey: node.key, depth: depth + 1, selectable: true, kind: "more", node: undefined, open: false, openable: false, expandKey: `${node.key}#body`, lines: [fit(`${prefix}${dim(p, `▸ ${hidden} more line${hidden === 1 ? "" : "s"}`)}`)] });
        }
      }
      if (node.meta) {
        rows.push({ key: `${node.key}#meta`, parentKey: node.key, depth: depth + 1, selectable: false, kind: "content", node: undefined, open: false, openable: false, lines: [prefix + truncateToWidth(node.meta, cw)] });
      }
      const children = node.children ?? [];
      // `tail` caps the thread: the rest hides behind `▸ N earlier`.
      const thread = counted(node);
      const earlier = node.tail !== undefined && !expanded.has(`${node.key}#earlier`) ? Math.max(0, thread.length - node.tail) : 0;
      const hiddenKids = new Set(thread.slice(0, earlier));
      const firstShown = earlier > 0 ? thread[earlier] : undefined;
      for (const child of children) {
        if (hiddenKids.has(child)) continue;
        if (child === firstShown) {
          rows.push({ key: `${node.key}#earlier`, parentKey: node.key, depth: depth + 1, selectable: true, kind: "more", node: undefined, open: false, openable: false, expandKey: `${node.key}#earlier`, lines: [fit(`${prefix}${dim(p, `▸ ${earlier} earlier`)}`)] });
        }
        emit(child, depth + 1, inner, node.key);
      }
    }
    for (const child of node.attached ?? []) emit(child, depth + 1, [...bars, isOpen], node.key);
  };

  for (const node of nodes) emit(node, 0, [], undefined);
  return rows;
}

/** Lines of an inline image in the rendered lines of a tree, and what a cut-off image shows instead. */
export interface ImageBlock {
  start: number;
  end: number;
  blank: string;
}

/** What the footer needs to know about the selected row. */
export interface SelectedInfo {
  row: LRow;
  node: Node | undefined;
  /** Inside an item (a child or an artifact under an entry). */
  hasParent: boolean;
}

export class RowTree {
  /** Keys of the open items. */
  readonly open = new Set<string>();
  /** What is shown in full: `<key>#body` and `<key>#earlier` of items whose `▸ N more lines` or `▸ N earlier` row was opened. */
  readonly expanded = new Set<string>();
  selected: string | undefined;
  private nodes: readonly Node[] = [];
  private cache: { width: number; rows: LRow[] } | undefined;
  private lastWidth = 100;
  private revealPending = false;
  /** The reveal after a jump puts the row near the top of the view. */
  private revealTop = false;
  /** The first selection of a "last" tree: the view goes to the very end, past the artifacts under the newest entry. */
  private endPending = false;
  /** An item was just opened (or its body or thread shown in full): keep its whole block in view, not only its row. */
  private blockPending = false;
  /** Where each row's lines sit in the last `render`. */
  private spans: { key: string; start: number; end: number; selectable: boolean; row: LRow }[] = [];

  constructor(
    private readonly env: LayoutEnv,
    private readonly initial: "first" | "last" = "first",
  ) {}

  setNodes(nodes: readonly Node[]): void {
    this.nodes = nodes;
    this.cache = undefined;
  }

  invalidate(): void {
    this.cache = undefined;
  }

  /** The rows for a content width (without the gutter); the selection is repaired when its row is gone. */
  rows(width: number = this.lastWidth): LRow[] {
    if (!this.cache || this.cache.width !== width) {
      this.lastWidth = width;
      this.cache = { width, rows: layout(this.nodes, this.open, this.expanded, width, this.env) };
    }
    const rows = this.cache.rows;
    const selectable = rows.filter((r) => r.selectable);
    if (!selectable.some((r) => r.key === this.selected)) {
      const parent = this.selected !== undefined ? selectable.find((r) => r.key === this.selected!.split("#")[0]) : undefined;
      // "last": the newest entry (the last top-level row), not an artifact or link row under it.
      const newest = selectable.findLast((r) => r.parentKey === undefined) ?? selectable.at(-1);
      const fallback = parent ?? (this.initial === "last" ? newest : selectable[0]);
      this.selected = fallback?.key;
      if (fallback) this.revealPending = true;
      if (fallback && !parent && this.initial === "last") this.endPending = true;
    }
    return rows;
  }

  private selectableRows(): LRow[] {
    return this.rows().filter((r) => r.selectable);
  }

  selectedRow(): LRow | undefined {
    return this.rows().find((r) => r.key === this.selected && r.selectable);
  }

  info(): SelectedInfo | undefined {
    const row = this.selectedRow();
    return row ? { row, node: row.node, hasParent: row.parentKey !== undefined } : undefined;
  }

  select(key: string | undefined): void {
    if (key === undefined || key === this.selected) return;
    this.selected = key;
    this.revealPending = true;
    this.revealTop = false;
  }

  move(delta: number): void {
    const list = this.selectableRows();
    if (list.length === 0) return;
    const at = list.findIndex((r) => r.key === this.selected);
    this.select(list[Math.max(0, Math.min(list.length - 1, (at < 0 ? 0 : at) + delta))]!.key);
  }

  /** The first node (in tree order, open or not) with this `ref`, with the nodes above it. */
  find(ref: string): { node: Node; path: Node[] } | undefined {
    const walk = (nodes: readonly Node[], path: Node[]): { node: Node; path: Node[] } | undefined => {
      for (const node of nodes) {
        if (node.ref === ref) return { node, path };
        const hit = walk([...(node.children ?? []), ...(node.attached ?? [])], [...path, node]);
        if (hit) return hit;
      }
      return undefined;
    };
    return walk(this.nodes, []);
  }

  /**
   * A jump: open the items above the node, show a thread row that its `▸ N earlier` hides, select the node, open it
   * (when `openIt`) and scroll it near the top. Returns false when no node has the `ref`.
   */
  reveal(ref: string, openIt = true): boolean {
    const hit = this.find(ref);
    if (!hit) return false;
    const chain = [...hit.path, hit.node];
    chain.forEach((node, i) => {
      if (i < chain.length - 1) this.open.add(node.key);
      const parent = i > 0 ? chain[i - 1]! : undefined;
      if (parent?.tail !== undefined) {
        const thread = counted(parent);
        const at = thread.indexOf(node);
        if (at >= 0 && at < thread.length - parent.tail) this.expanded.add(`${parent.key}#earlier`);
      }
    });
    if (openIt && isOpenable(hit.node)) this.open.add(hit.node.key);
    this.cache = undefined;
    this.selected = hit.node.key;
    this.revealPending = true;
    this.revealTop = true;
    return true;
  }

  /** `[` / `]`: the previous or next row at the same level under the same parent; stops at the ends. */
  sibling(delta: number): void {
    const row = this.selectedRow();
    if (!row) return;
    const same = this.selectableRows().filter((r) => r.parentKey === row.parentKey);
    const at = same.findIndex((r) => r.key === row.key);
    this.select(same[Math.max(0, Math.min(same.length - 1, at + delta))]?.key);
  }

  /** `p`: from a row inside an item to the item's row. */
  parent(): boolean {
    const row = this.selectedRow();
    if (!row || row.parentKey === undefined) return false;
    this.select(row.parentKey);
    return true;
  }

  /**
   * After a scroll key: when the selected row is out of view, select the first (`up`) or last (`down`) selectable row
   * on show. The view stays where it is. Returns whether the selection moved.
   */
  keepInView(top: number, height: number, direction: "up" | "down"): boolean {
    const bottom = top + height;
    const shown = this.spans.filter((s) => s.selectable && s.start < bottom && s.end > top);
    if (shown.length === 0 || shown.some((s) => s.key === this.selected)) return false;
    this.selected = (direction === "up" ? shown[0] : shown.at(-1))!.key;
    return true;
  }

  /**
   * The row at a line of the last `render`, for a click: the row itself, or the item that an open content row belongs
   * to. `activate`: the click does what `Enter` does (a row that opens, a link or a `▸ N more` row, or the row was
   * selected already).
   */
  hitAt(line: number): { key: string; activate: boolean } | undefined {
    const span = this.spans.find((s) => line >= s.start && line < s.end);
    if (!span) return undefined;
    const { row } = span;
    if (!span.selectable) {
      return row.parentKey !== undefined && this.spans.some((s) => s.key === row.parentKey && s.selectable) ? { key: row.parentKey, activate: false } : undefined;
    }
    return { key: span.key, activate: span.key === this.selected || row.openable || row.kind === "more" || row.node?.link !== undefined };
  }

  selectFirst(): void {
    this.select(this.selectableRows()[0]?.key);
  }

  selectLast(): void {
    this.select(this.selectableRows().at(-1)?.key);
  }

  /** `Enter`: open or collapse the item, show the whole body, or report the link to follow. */
  activate(): Activation {
    const row = this.selectedRow();
    if (!row) return { kind: "none" };
    if (row.kind === "more") {
      if (row.expandKey !== undefined) this.expanded.add(row.expandKey);
      this.cache = undefined;
      // The `▸ N more` row is gone: the selection goes to its item, and the item's block is shown.
      this.blockPending = true;
      return { kind: "expanded" };
    }
    const node = row.node;
    if (!node) return { kind: "none" };
    if (node.link) return { kind: "link", target: node.link, node };
    if (!row.openable) return { kind: "none" };
    this.setOpen(node.key, !this.open.has(node.key));
    return { kind: "toggled", open: this.open.has(node.key) };
  }

  /**
   * `Space`: open or collapse the selected item, show the rest of a body or thread (a `▸ N more` row), or, on a row
   * inside an open item (a link, an artifact), collapse that item and select it.
   */
  toggle(): void {
    const row = this.selectedRow();
    if (!row) return;
    if (row.kind === "more") return void this.activate();
    if (row.openable && row.node) return this.setOpen(row.node.key, !this.open.has(row.node.key));
    if (row.parentKey !== undefined && this.open.has(row.parentKey)) {
      this.setOpen(row.parentKey, false);
      this.select(row.parentKey);
    }
  }

  private setOpen(key: string, open: boolean): void {
    // Also when it collapses: its row can be above the view.
    this.revealPending = true;
    if (open) {
      this.open.add(key);
      this.blockPending = true;
    } else {
      this.open.delete(key);
      this.expanded.delete(`${key}#body`);
      this.expanded.delete(`${key}#earlier`);
    }
    this.cache = undefined;
  }

  /**
   * All lines for a width, the selected row painted with `selectedBg` and `▌` in the first column, and the line range
   * to keep visible (the day separator right above the row included). `reveal` is true once after the selection moved.
   */
  render(width: number): { lines: string[]; focus: { start: number; end: number } | undefined; reveal: boolean; top: boolean; images: ImageBlock[] } {
    const p = this.env.palette;
    // A reset inside a line (a truncated title) would end the selection background: paint it again after each one.
    const bgOpen = p.bg("selectedBg", "\0").split("\0")[0]!;
    const paint = (line: string): string => p.bg("selectedBg", line).replaceAll("\x1b[0m", `\x1b[0m${bgOpen}`);
    const rows = this.rows(Math.max(1, width - GUTTER));
    const lines: string[] = [];
    let focus: { start: number; end: number } | undefined;
    let endFocus = false;
    /** The depth of the selected row while its block (the rows nested under it) is being laid out. */
    let blockDepth: number | undefined;
    let dayStart: number | undefined;
    const images: ImageBlock[] = [];
    this.spans = [];
    for (const row of rows) {
      const start = lines.length;
      if (row.image) images.push({ start: start + row.image.start, end: start + row.image.end, blank: " ".repeat(GUTTER) + row.image.blank });
      const selected = row.selectable && row.key === this.selected;
      for (const line of row.lines) {
        lines.push(selected ? paint(truncateToWidth(`${p.fg("accent", "▌")} ${line}`, width, "…", true)) : `${" ".repeat(GUTTER)}${line}`);
      }
      this.spans.push({ key: row.key, start, end: lines.length, selectable: row.selectable, row });
      if (blockDepth !== undefined) {
        if (row.depth > blockDepth && focus) focus.end = lines.length;
        else blockDepth = undefined;
      }
      if (selected) focus = { start: dayStart ?? start, end: lines.length };
      if (selected && this.blockPending) blockDepth = row.depth;
      if (selected && this.endPending) endFocus = true;
      dayStart = row.kind === "day" ? (dayStart ?? start) : undefined;
    }
    if (focus && endFocus) focus.end = lines.length;
    const reveal = this.revealPending;
    const top = this.revealTop;
    this.revealPending = false;
    this.revealTop = false;
    this.endPending = false;
    this.blockPending = false;
    return { lines, focus, reveal, top, images };
  }
}
