import type { Author } from "../store.ts";

/** The plan title: its first `#` heading, else its first line, else `Plan`. */
export function planTitle(markdown: string): string {
  const lines = markdown.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  const heading = lines.find((l) => /^#{1,6}\s+\S/.test(l));
  const text = heading ? heading.replace(/^#{1,6}\s+/, "").replace(/\s+#+\s*$/, "") : lines[0];
  return text ?? "Plan";
}

/** One line at most `max` characters. */
export function clip(text: string, max = 100): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

export const authorLabel = (author: Author | undefined): string => author?.name ?? author?.kind ?? "unknown";

/** `2026-12-15 10:05`, UTC. */
export const shortTime = (ts: string): string => ts.slice(0, 16).replace("T", " ");
