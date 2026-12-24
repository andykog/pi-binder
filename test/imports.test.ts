import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const src = new URL("../src/", import.meta.url).pathname;
const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
/** Packages and files that a file loads at run time (`import type` is erased). */
const loads = (file: string): string[] => [...readFileSync(join(src, file), "utf8").matchAll(/^(?:import|export) (?!type\b)[^;]*?from "([^"]+)";/gm)].map((m) => m[1]!);

it("nothing that OpenCode loads needs a Pi package", () => {
  const seen = new Set<string>();
  const visit = (file: string, from: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const name of loads(file)) {
      if (name.startsWith(".")) visit(join(file, "..", name), file);
      else expect(name, `${file}, loaded by ${from}`).not.toContain("@earendil-works/");
    }
  };
  visit("opencode/index.ts", "OpenCode");
  visit("opencode/tui.tsx", "OpenCode");
  expect(seen.size).toBeGreaterThan(20);
  expect(files).toEqual(expect.arrayContaining([...seen]));
});
