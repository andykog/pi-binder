import { sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { LRow, RowTree } from "./rows.ts";
import type { Palette } from "./style.ts";
import type { Viewport } from "./viewport.ts";

/** Columns `start` up to, not including, `end` of a line. */
export interface Span {
  line: number;
  start: number;
  end: number;
}
/** One span for each line the match is on: a phrase can wrap. */
export type Match = Span[];

/** Lines shown around a match that the view scrolls to. */
const MARGIN = 3;
/** Wide enough that a body has no wrapped lines. */
const UNWRAPPED = 1000;

/** Where a phrase is in rendered lines: case is ignored, and any whitespace, line ends included, matches a space. */
export function findMatches(lines: readonly string[], query: string): Match[] {
  const words = query.split(/\s+/).filter((w) => w !== "");
  if (words.length === 0) return [];
  const plain = lines.map((l) => stripTerminalSequences(l));
  const phrase = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "giu");
  const matches: Match[] = [];
  let line = 0;
  let lineStart = 0;
  for (const found of plain.join("\n").matchAll(phrase)) {
    while (lineStart + plain[line]!.length < found.index) lineStart += plain[line++]!.length + 1;
    const match: Match = [];
    found[0].split("\n").forEach((part, i) => {
      const text = part.trim();
      if (text === "") return;
      const at = (i === 0 ? found.index - lineStart : 0) + part.indexOf(text);
      const start = visibleWidth(plain[line + i]!.slice(0, at));
      match.push({ line: line + i, start, end: start + visibleWidth(text) });
    });
    matches.push(match);
  }
  return matches;
}

/** The search of the Plan tab: it marks the matches in the text and goes from one to the next; no row is hidden. */
export class PlanFind {
  query = "";
  private matches: Match[] = [];
  /** The current match. */
  private at = 0;
  /** For the next `render`, which has the lines: the query changed, and how many matches to move. */
  private typed = false;
  private steps = 0;
  /** The view and the selection when `/` was pressed. */
  private home: { top: number; selected: string | undefined } = { top: 0, selected: undefined };
  /** The collapsed rows that the query being typed opened. */
  private opened: string[] = [];

  constructor(private readonly palette: Palette) {}

  get active(): boolean {
    return this.query.trim() !== "";
  }

  /** `2/7`, or undefined without a match. As of the last `render`. */
  get position(): string | undefined {
    return this.matches.length > 0 ? `${this.at + 1}/${this.matches.length}` : undefined;
  }

  /** `/`: typing starts. */
  start(tree: RowTree, view: Viewport): void {
    this.home = { top: view.view.top, selected: tree.selected };
  }

  /** The query while it is typed: collapsed rows with a match open, the ones that no longer match collapse again. */
  type(query: string, tree: RowTree): void {
    this.query = query;
    // The next `render` finds them; an empty query has none.
    this.matches = [];
    this.typed = true;
    this.steps = 0;
    for (const key of this.opened) tree.open.delete(key);
    tree.invalidate();
    this.opened = tree.rows().filter((r) => r.openable && !r.open && this.inBody(r)).map((r) => r.key);
    for (const key of this.opened) tree.open.add(key);
    tree.invalidate();
  }

  private inBody(row: LRow): boolean {
    const body = row.node?.body;
    return body !== undefined && "render" in body && findMatches(body.render(UNWRAPPED).lines, this.query).length > 0;
  }

  /** `Enter`: the marks stay, and so do the rows that the search opened. */
  keep(): void {
    this.opened = [];
  }

  /** `Esc` while typing: back to where `/` was pressed. */
  cancel(tree: RowTree, view: Viewport): void {
    this.type("", tree);
    this.goHome(tree, view);
    this.clear();
  }

  /** Drops the marks; the view stays. */
  clear(): void {
    this.query = "";
    this.matches = [];
    this.typed = false;
    this.steps = 0;
  }

  /** `n` / `N`: the next or previous match, around the ends. */
  move(delta: number): void {
    this.steps += delta;
  }

  private goHome(tree: RowTree, view: Viewport): void {
    tree.selected = this.home.selected;
    view.scroll.scrollTo(this.home.top);
  }

  /** The visible lines with the matches marked. After a jump the current match is in view and its row is selected. */
  render(tree: RowTree, view: Viewport, width: number, height: number): string[] {
    let { lines, focus, reveal, top } = tree.render(width);
    this.matches = findMatches(lines, this.query);
    const count = this.matches.length;
    const jumped = this.typed || this.steps !== 0;
    // While typing: the first match from where `/` was pressed, else the first one.
    if (this.typed) this.at = Math.max(0, this.matches.findIndex((m) => m[0]!.line >= this.home.top));
    // A refresh can leave fewer matches.
    this.at = count === 0 ? 0 : (((Math.min(this.at, count - 1) + this.steps) % count) + count) % count;
    const current = this.matches[this.at];
    if (jumped) {
      if (current) {
        const { line } = current[0]!;
        // Set directly: `select` would scroll to the title of the row.
        tree.selected = tree.hitAt(line)?.key ?? tree.selected;
        const margin = Math.min(MARGIN, Math.floor((height - 1) / 2));
        focus = { start: Math.max(0, line - margin), end: Math.min(lines.length, line + margin + 1) };
        reveal = true;
        top = false;
      } else if (this.typed) this.goHome(tree, view);
      // Again, for the selection.
      lines = tree.render(width).lines;
    }
    this.typed = false;
    this.steps = 0;

    const shown = view.render(lines, width, height, focus, reveal, top);
    const first = view.view.top;
    const spans = this.matches.flatMap((match) => match.map((span) => ({ ...span, current: match === current })));
    return shown.map((line, y) => this.mark(line, spans.filter((s) => s.line === first + y)));
  }

  /** `sliceByColumn` starts a slice with the styles before it, so the text after a mark keeps its look. */
  private mark(line: string, spans: (Span & { current: boolean })[]): string {
    if (spans.length === 0) return line;
    const p = this.palette;
    let out = "";
    let at = 0;
    for (const { start, end, current } of spans) {
      const text = p.bg("searchMatchBg", p.fg("searchMatchText", stripTerminalSequences(sliceByColumn(line, start, end - start))));
      out += sliceByColumn(line, at, start - at) + (current ? p.bold(`\x1b[7m${text}\x1b[27m`) : text);
      at = end;
    }
    // One column more than is left: the codes at the very end close what is still open.
    return out + sliceByColumn(line, at, visibleWidth(line) - at + 1);
  }
}
