import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { decodeKittyPrintable, stripTerminalSequences } from "@earendil-works/pi-tui";
import type { BinderEvent } from "../store.ts";

/** What the viewer uses of Pi's `Theme`. Tests pass a stub. */
export type Palette = Pick<Theme, "fg" | "bg" | "bold">;

export const dim = (p: Palette, text: string): string => p.fg("dim", text);

/** One line: runs of whitespace (newlines included) become one space. */
export const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The character a key press types, or undefined (also for Ctrl/Alt chords and pastes). */
export function printable(data: string): string | undefined {
  const kitty = decodeKittyPrintable(data);
  if (kitty !== undefined) return kitty;
  const chars = [...data];
  if (chars.length !== 1) return undefined;
  const code = data.codePointAt(0)!;
  return code >= 32 && code !== 127 ? data : undefined;
}

/** What an input adds to a search box: the character of a key press, or a paste (Pi sends it whole) as one line. */
export function typedText(data: string): string | undefined {
  const paste = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data)?.[1];
  if (paste === undefined) return printable(data);
  // The line end of a copied line is not a part of the search.
  const text = stripTerminalSequences(paste).replace(/^[\r\n]+|[\r\n]+$/g, "").replace(/\s+/g, " ").replace(/[\x00-\x1f\x7f]/g, "");
  return text === "" ? undefined : text;
}

// ---------------------------------------------------------------------------------------------------------------------
// Severity

/** Strong (0: P0, critical) to dim (4: P4, nit). Anything not recognized has no level. */
export function severityLevel(severity: string | undefined): number | undefined {
  const s = severity?.trim().toLowerCase();
  if (!s) return undefined;
  const p = /^p([0-4])$/.exec(s);
  if (p) return Number(p[1]);
  const sev = /^(?:s|sev)([1-4])$/.exec(s);
  if (sev) return Number(sev[1]) - 1;
  const words: Record<string, number> = { critical: 0, blocker: 0, major: 1, high: 1, medium: 2, minor: 3, low: 3, nit: 4, trivial: 4 };
  return Object.hasOwn(words, s) ? words[s] : undefined;
}

const LEVEL_COLORS: ThemeColor[] = ["error", "error", "warning", "muted", "dim"];

export function severityColor(severity: string | undefined): ThemeColor | undefined {
  const level = severityLevel(severity);
  return level === undefined ? undefined : LEVEL_COLORS[level];
}

/** The severity as written, in the color of its level (none when the level is not recognized). */
export function severityText(p: Palette, severity: string): string {
  const level = severityLevel(severity);
  if (level === undefined) return severity;
  const text = p.fg(LEVEL_COLORS[level]!, severity);
  return level === 0 ? p.bold(text) : text;
}

// ---------------------------------------------------------------------------------------------------------------------
// Authors

const SOURCE_SHORT: Record<string, string> = { github: "gh", gitlab: "gl" };

/**
 * The author as shown: `User`, `reviewer`, `alice (gh)`, `subagent:3f2a`. Undefined for the root agent (`main`),
 * which is left out.
 */
export function authorName(event: BinderEvent, rootId: string): string | undefined {
  const author = event.author;
  const name = author.name ?? (author.kind === "human" ? "User" : author.kind);
  if (author.kind === "agent" && (name === "main" || (event.session === rootId && name === event.recorded_by?.name))) return undefined;
  return authorLabel(event);
}

/** The author's name, `main` and the main session included, with the source of an outside comment: `alice (GH)`. */
export function authorLabel(event: BinderEvent): string {
  const author = event.author;
  const name = author.name ?? (author.kind === "human" ? "User" : author.kind);
  const source = typeof event.source === "string" && event.source !== "" ? event.source : undefined;
  return source && author.kind !== "agent" ? `${name} (${SOURCE_SHORT[source] ?? source})` : name;
}

export const AUTHOR_COLORS: Record<BinderEvent["author"]["kind"], ThemeColor> = { human: "accent", bot: "warning", agent: "mdLink" };

/** The author, colored by kind. */
export function authorTag(p: Palette, event: BinderEvent, rootId: string): string | undefined {
  const name = authorName(event, rootId);
  return name === undefined ? undefined : p.fg(AUTHOR_COLORS[event.author.kind], name);
}

/** Human and bot entries look different from agent entries: their title takes the author's color. */
export function toned(p: Palette, event: BinderEvent, text: string): string {
  if (event.author.kind === "human") return p.fg("accent", text);
  if (event.author.kind === "bot") return p.fg("warning", text);
  return text;
}

// ---------------------------------------------------------------------------------------------------------------------
// Dates and sizes

export interface Clock {
  /** `10:05` */
  time(ts: string): string;
  /** `2026-12-15`, to tell days apart. */
  day(ts: string): string;
  /** `Tue 16 Dec` */
  dayLabel(ts: string): string;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string | undefined, key: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const id = `${timeZone ?? ""}|${key}`;
  let f = formatters.get(id);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { ...options, ...(timeZone ? { timeZone } : {}) });
    formatters.set(id, f);
  }
  return f;
}

function parts(ts: string, timeZone: string | undefined, key: string, options: Intl.DateTimeFormatOptions): Record<string, string> | undefined {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return undefined;
  const out: Record<string, string> = {};
  for (const part of formatter(timeZone, key, options).formatToParts(date)) out[part.type] = part.value;
  return out;
}

/** Times in `timeZone` (default: the local one). */
export function makeClock(timeZone?: string): Clock {
  const numeric: Intl.DateTimeFormatOptions = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  const words: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" };
  return {
    time(ts) {
      const p = parts(ts, timeZone, "numeric", numeric);
      return p ? `${p.hour}:${p.minute}` : "??:??";
    },
    day(ts) {
      const p = parts(ts, timeZone, "numeric", numeric);
      return p ? `${p.year}-${p.month}-${p.day}` : "????-??-??";
    },
    dayLabel(ts) {
      const p = parts(ts, timeZone, "words", words);
      return p ? `${p.weekday} ${p.day} ${p.month}` : "?";
    },
  };
}

/** `412 B`, `3 KB`, `1.4 MB`. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}
