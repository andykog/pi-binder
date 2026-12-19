import type { PlanStep } from "./derive.ts";

/**
 * The plan as one Markdown document, for the agent's plan tools, for editing it in `/binder` and for diffs: the plan
 * text, then each step under a hidden marker that holds its number, to the end. HTML comments do not show in Markdown
 * previews.
 *
 *     # The plan
 *
 *     <!--[ step 1 ]-->
 *     ## Store and tools
 *
 *     What it covers.
 */

/** `<!--[ step 3 ]-->`. */
const MARKER_RE = /^<!--\[\s*step\s+(\d+)\s*\]-->\s*$/;
/** A code fence line (CommonMark: the info string of a backtick fence has no backtick, so ```` ```x``` ```` is inline code). */
const FENCE_RE = /^\s{0,3}(`{3,}(?=[^`]*$)|~{3,})/;

/** The open fence after `line`, given the open fence before it. */
function fenceAfter(fence: string | undefined, line: string): string | undefined {
  const mark = FENCE_RE.exec(line)?.[1];
  if (fence === undefined) return mark;
  return mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark ? undefined : fence;
}

/**
 * A section of the document (the plan text or a description), trimmed, with a fence it leaves open closed: else the fence
 * would hide the markers below it, and their steps would become text.
 */
function section(text: string): string {
  const trimmed = trimBlankLines(text);
  let fence: string | undefined;
  for (const line of trimmed.split("\n")) fence = fenceAfter(fence, line);
  return fence === undefined ? trimmed : `${trimmed}\n${fence}`;
}

/** Where things are in a plan document. Lines count from 1; a range is first to last line, both included. */
export interface DocLayout {
  text: string;
  /** The number of lines (the final newline does not start one). */
  lines: number;
  /** The plan text, or undefined when there is none. */
  markdown: { start: number; end: number } | undefined;
  /** Each step block: from its marker to the last line of its description (or its title). */
  steps: { n: number; start: number; end: number }[];
}

/** The document of a plan, with the line range of each part. */
export function layoutDoc(markdown: string, steps: readonly PlanStep[]): DocLayout {
  const hasText = markdown.trim() !== "";
  const parts: string[] = [];
  if (hasText) parts.push(section(markdown));
  for (const s of steps) parts.push([`<!--[ step ${s.n} ]-->`, `## ${s.title}`, ...(s.description?.trim() ? ["", section(s.description)] : [])].join("\n"));
  // Parts are separated by one blank line.
  let line = 1;
  const ranges = parts.map((part) => {
    const range = { start: line, end: line + part.split("\n").length - 1 };
    line = range.end + 2;
    return range;
  });
  const first = hasText ? 1 : 0;
  return {
    text: parts.length === 0 ? "" : `${parts.join("\n\n")}\n`,
    lines: ranges.at(-1)?.end ?? 0,
    markdown: hasText ? ranges[0] : undefined,
    steps: steps.map((s, i) => ({ n: s.n, ...ranges[first + i]! })),
  };
}

/** The document of a plan. */
export function toDoc(markdown: string, steps: readonly PlanStep[]): string {
  return layoutDoc(markdown, steps).text;
}

/** A step whose number was already used by another step in the document, and the free number it got instead. */
export interface Renumbered {
  from: number;
  to: number;
  title: string;
}

export type ParsedDoc = { markdown: string; steps: PlanStep[]; renumbered: Renumbered[] } | { error: string };

/** A title as comparisons see it: case and repeated white space do not count. */
export const normalizeTitle = (title: string): string => title.replace(/\s+/g, " ").trim().toLowerCase();

const sameTitle = (a: string, b: string): boolean => normalizeTitle(a) === normalizeTitle(b);

/**
 * Reads a document back. `current` is the revision it is saved on top of: text that did not change keeps its exact stored
 * form (the document trims blank lines around it and closes a fence it leaves open). Everything above the first marker
 * is the plan text. A number used by several steps stays with the one whose title the current step of that number has
 * (else the first); the others get free numbers, after every number in the document and in `current`.
 */
export function fromDoc(text: string, current: { markdown: string; steps: readonly PlanStep[] }): ParsedDoc {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const markers: { at: number; n: number }[] = [];
  let fence: string | undefined;
  let fenceAt = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const inFence = fence !== undefined;
    fence = fenceAfter(fence, line);
    if (!inFence && fence !== undefined) fenceAt = i;
    if (inFence || fence !== undefined) continue;
    const marker = MARKER_RE.exec(line);
    if (marker) markers.push({ at: i, n: Number(marker[1]) });
  }
  // A fence that is never closed reads the rest as text: refuse it when that would hide step markers.
  if (fence !== undefined && lines.slice(fenceAt + 1).some((l) => MARKER_RE.test(l))) {
    return { error: `line ${fenceAt + 1}: this code fence is never closed, so the step markers below it would be read as text; close it` };
  }

  const firstAt = markers[0]?.at ?? lines.length;
  const edited = trimBlankLines(lines.slice(0, firstAt).join("\n"));
  const markdown = edited === section(current.markdown) ? current.markdown : edited;

  const before = new Map(current.steps.map((s) => [s.n, s]));
  const blocks: PlanStep[] = [];
  for (const [k, m] of markers.entries()) {
    const body = lines.slice(m.at + 1, markers[k + 1]?.at ?? lines.length);
    const titleAt = body.findIndex((l) => l.trim() !== "");
    if (titleAt === -1) return { error: `line ${m.at + 1}: the step has no title; write it on the line after the marker` };
    const step: PlanStep = { n: m.n, title: body[titleAt]!.replace(/^\s{0,3}#{1,6}\s+/, "").trim() };
    const description = trimBlankLines(body.slice(titleAt + 1).join("\n"));
    if (description !== "") {
      const stored = before.get(m.n)?.description;
      step.description = stored !== undefined && section(stored) === description ? stored : description;
    }
    blocks.push(step);
  }

  // Duplicate numbers: the step that matches the current step of that number keeps it, else the first one.
  const keeper = new Map<number, PlanStep>();
  for (const s of blocks) {
    const held = keeper.get(s.n);
    const stored = before.get(s.n);
    if (!held || (stored && !sameTitle(held.title, stored.title) && sameTitle(s.title, stored.title))) keeper.set(s.n, s);
  }
  let next = Math.max(-1, ...blocks.map((s) => s.n), ...current.steps.map((s) => s.n)) + 1;
  const renumbered: Renumbered[] = [];
  const steps = blocks.map((s) => {
    if (keeper.get(s.n) === s) return s;
    const to = next++;
    renumbered.push({ from: s.n, to, title: s.title });
    return { ...s, n: to };
  });
  return { markdown, steps, renumbered };
}

/** `Step number 2 was used twice: "Docs" is now step 5.` */
export function renumberedText(renumbered: readonly Renumbered[]): string[] {
  return renumbered.map((r) => `Step number ${r.from} was used twice: "${r.title}" is now step ${r.to}.`);
}

/** Removes blank lines at the start and white space at the end, keeping the indentation of the first line. */
function trimBlankLines(text: string): string {
  return text.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
}
