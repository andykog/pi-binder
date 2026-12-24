import { generateDiffString } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { diffText } from "../src/diff.ts";

const lines = (n: number, change: Record<number, string | null> = {}) =>
  Array.from({ length: n }, (_, i) => (i in change ? change[i] : `line ${i}`))
    .filter((l) => l !== null)
    .join("\n");

describe("diffText", () => {
  it.each([
    ["a new text", "", "a\nb\n"],
    ["a removed text", "a\nb", ""],
    ["a change at the start", lines(30), lines(30, { 0: "new" })],
    ["a change at the end", lines(30), lines(30, { 29: "new" })],
    ["changes far apart", lines(40), lines(40, { 5: "x", 30: null })],
    ["changes close together (all context shown)", lines(40), lines(40, { 5: "x", 14: "y" })],
    ["changes one line too far", lines(40), lines(40, { 5: "x", 15: "y" })],
    ["a final newline", "a\nb", "a\nb\n"],
    ["empty lines", "a\n\n\nb", "a\n\nb\n\n"],
  ])("is what Pi makes: %s", (_name, before, after) => {
    expect(diffText(before, after)).toBe(generateDiffString(before, after).diff);
  });
});
