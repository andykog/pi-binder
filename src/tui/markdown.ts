import { Markdown } from "@earendil-works/pi-tui";
import type { MarkdownTheme } from "@earendil-works/pi-tui";

const TRAILING_SPACES = /[ ]+((?:\x1b\[[0-9;]*m)*)$/;
const MAX_CACHED = 200;

/** Markdown as lines for a width (the `Markdown` component, without its padding), remembered per text and width. */
export function markdownRenderer(theme: MarkdownTheme): (text: string, width: number) => string[] {
  const cache = new Map<string, string[]>();
  return (text, width) => {
    const key = `${width}\0${text}`;
    let lines = cache.get(key);
    if (!lines) {
      lines = new Markdown(text, 0, 0, theme).render(width).map((line) => line.replace(TRAILING_SPACES, "$1"));
      if (cache.size >= MAX_CACHED) cache.clear();
      cache.set(key, lines);
    }
    return lines;
  };
}
