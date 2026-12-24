import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const root = new URL("../", import.meta.url).pathname;
const filesOf = (dir: string): string[] => readdirSync(join(root, dir), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => join(dir, f));
/** Packages and files that a file loads at run time (`import type` is erased). */
const loads = (file: string): string[] => [...readFileSync(join(root, file), "utf8").matchAll(/^(?:import|export) (?!type\b)[^;]*?from "([^"]+)";/gm)].map((m) => m[1]!);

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
  visit("src/opencode/index.ts", "OpenCode");
  visit("src/opencode/tui.tsx", "OpenCode");
  expect(seen.size).toBeGreaterThan(20);
  expect([...filesOf("src"), ...filesOf("gui")]).toEqual(expect.arrayContaining([...seen]));
});

it("the desktop panel has the version of the package", () => {
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
  expect(readFileSync(join(root, "gui/plugin.toml"), "utf8")).toContain(`\nversion = "${version}"\n`);
});

it("the desktop panel loads only its own files and what the app provides", () => {
  for (const file of filesOf("gui")) for (const name of loads(file)) expect(name, file).toMatch(/^(\.\/[\w-]+\.ts|@opencode\/(plugin|ui))$/);
});
