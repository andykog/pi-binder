import { matchesKey, ScrollView } from "@earendil-works/pi-tui";
import type { KeybindingsManager } from "@earendil-works/pi-tui";
import type { ImageBlock } from "./rows.ts";
import { printable } from "./style.ts";

/** Which way a scroll key moved the view; `top` and `bottom` are `g` and `G`. */
export type ScrollKey = "up" | "down" | "top" | "bottom";

/** The lines of the view that the scrollbar thumb covers: `start` up to, not including, `end`. */
export interface Thumb {
  start: number;
  end: number;
}

/**
 * Overlay-local clipping: overlays are not part of Pi's scroll layout, so the overlay drives its `ScrollView` itself
 * (the pattern of pi-subagents' fleet view): render the content, `updateLayout(contentHeight, viewportHeight)`,
 * return the visible slice.
 */
export class Viewport {
  private readonly body = {
    lines: [] as string[],
    render(): string[] {
      return this.lines;
    },
    invalidate(): void {},
  };
  readonly scroll = new ScrollView(this.body, { follow: "none", overscroll: "contain" });
  /** The content height of the last `render`; undefined before the first one. */
  private contentHeight: number | undefined;
  /** The files changed: where the view stood before the rows were rebuilt (kept until the next `render`). */
  private refreshFrom: { atEnd: boolean; height: number } | undefined;
  /** The last `render` scrolled to the end to show new rows. */
  followed = false;

  constructor(private readonly requestRender: () => void) {}

  /** The view shows the last line (or all of the content). */
  get atEnd(): boolean {
    return this.scroll.scrollTop + this.scroll.viewportHeight >= (this.contentHeight ?? 0);
  }

  /**
   * The files changed and the rows will be rebuilt. At the next `render`, when the content grew, a view that was at the
   * end follows it to the new end; another view stays where it is.
   */
  markRefresh(): void {
    // A view never shown opens where its tab opens.
    if (this.contentHeight !== undefined) this.refreshFrom ??= { atEnd: this.atEnd, height: this.contentHeight };
  }

  /** The lines on show: the first one and how many. */
  get view(): { top: number; height: number } {
    return { top: this.scroll.scrollTop, height: this.scroll.viewportHeight };
  }

  /** The scrollbar thumb of the last `render`, in lines of the view; undefined when all of the content fits. */
  get thumb(): Thumb | undefined {
    const { top, height } = this.view;
    const content = this.contentHeight ?? 0;
    if (height <= 0 || content <= height) return undefined;
    // The proportions of Pi's own scrollbar.
    const size = Math.max(Math.min(2, height), Math.round((height * height) / content));
    const start = Math.round((top / (content - height)) * (height - size));
    return { start, end: start + size };
  }

  /**
   * `focus` is the line range to keep in view when `reveal` is set (the selection moved). A row taller than the
   * viewport shows its start. An inline image shows only when all of its lines do: a part of one would draw over the
   * frame, so its lines are replaced by `blank` (terminals draw an image by its first or last line, whole).
   */
  render(lines: string[], width: number, height: number, focus?: { start: number; end: number }, reveal = false, top = false, images: readonly ImageBlock[] = []): string[] {
    this.body.lines = lines;
    const rendered = this.scroll.render(width);
    this.scroll.updateLayout(rendered.length, height, this.requestRender);
    this.contentHeight = rendered.length;
    this.followed = false;
    const from = this.refreshFrom;
    this.refreshFrom = undefined;
    if (from?.atEnd && rendered.length > from.height) {
      this.scroll.scrollToEnd();
      this.followed = true;
    }
    if (reveal && focus) {
      const at = this.scroll.scrollTop;
      const view = this.scroll.viewportHeight;
      // After a jump the row goes to the top of the view.
      if (top) this.scroll.scrollTo(focus.start);
      else if (focus.start < at) this.scroll.scrollTo(focus.start);
      else if (focus.end > at + view) this.scroll.scrollTo(focus.end - focus.start > view ? focus.start : focus.end - view);
    }
    const first = this.scroll.scrollTop;
    const last = first + this.scroll.viewportHeight;
    const visible = rendered.slice(first, last);
    for (const image of images) {
      if (image.start >= first && image.end <= last) continue;
      for (let i = Math.max(image.start, first); i < Math.min(image.end, last); i++) visible[i - first] = image.blank;
    }
    return visible;
  }

  /**
   * Pi's `tui.altScreen.*` scroll actions, plus less-style keys: ctrl+f page down (space opens and collapses), ctrl+b page up,
   * ctrl+d / ctrl+u half page, g / G top and bottom. With `typing` (a search box has the keys) only the chords scroll.
   * Returns which way the view moved, or undefined when the key is not a scroll key.
   */
  handleKey(data: string, keybindings: Pick<KeybindingsManager, "matches">, typing = false): ScrollKey | undefined {
    const page = Math.max(1, this.scroll.viewportHeight - 1);
    const half = Math.max(1, Math.floor(this.scroll.viewportHeight / 2));
    const is = (id: Parameters<KeybindingsManager["matches"]>[1]): boolean => keybindings.matches(data, id);
    let delta: number | undefined;
    if (is("tui.altScreen.pageUp") || matchesKey(data, "ctrl+b")) delta = -page;
    else if (is("tui.altScreen.pageDown") || matchesKey(data, "ctrl+f")) delta = page;
    else if (is("tui.altScreen.halfPageUp") || matchesKey(data, "ctrl+u")) delta = -half;
    else if (is("tui.altScreen.halfPageDown") || matchesKey(data, "ctrl+d")) delta = half;
    else if (is("tui.altScreen.lineUp")) delta = -1;
    else if (is("tui.altScreen.lineDown")) delta = 1;
    if (delta !== undefined) {
      this.scroll.scrollBy(delta);
      return delta < 0 ? "up" : "down";
    }
    if (is("tui.altScreen.top") || (!typing && printable(data) === "g")) {
      this.scroll.scrollToStart();
      return "top";
    }
    if (is("tui.altScreen.bottom") || (!typing && printable(data) === "G")) {
      this.scroll.scrollToEnd();
      return "bottom";
    }
    return undefined;
  }
}
