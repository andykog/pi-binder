import { diffLines } from "diff";

/** Unchanged lines shown before and after a change. */
const CONTEXT = 4;

/**
 * The line diff of two texts: `+12 new`, `-12 old`, ` 12 same`, and ` ...` where unchanged lines are left out.
 * The format is the one of Pi's `edit` tool, so Pi's `renderDiff` can color it. It is our own, because OpenCode has no Pi to import it from.
 */
export function diffText(before: string, after: string): string {
  const width = String(Math.max(before.split("\n").length, after.split("\n").length)).length;
  const row = (sign: string, n: number | undefined, text: string) => `${sign}${(n === undefined ? "" : String(n)).padStart(width)} ${text}`;
  const parts = diffLines(before, after);
  const out: string[] = [];
  let oldLine = 1;
  let newLine = 1;
  parts.forEach((part, i) => {
    const lines = part.value.split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (part.added) for (const line of lines) out.push(row("+", newLine++, line));
    else if (part.removed) for (const line of lines) out.push(row("-", oldLine++, line));
    else {
      // The parts next to an unchanged one are changes: show the lines close to them.
      const head = i > 0 ? CONTEXT : 0;
      const tail = i < parts.length - 1 ? CONTEXT : 0;
      const skipped = head + tail < lines.length;
      lines.forEach((line, k) => {
        if (!skipped || k < head || k >= lines.length - tail) out.push(row(" ", oldLine + k, line));
        else if (k === head) out.push(row(" ", undefined, "..."));
      });
      oldLine += lines.length;
      newLine += lines.length;
    }
  });
  return out.join("\n");
}
