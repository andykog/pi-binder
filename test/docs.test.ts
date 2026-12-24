import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CHILD_LINE } from "../src/hooks.ts";
import { binderTools } from "../src/pi/tool.ts";
import { createToolEnv } from "../src/tools/index.ts";

it("docs/agent-api.md has every text the tools put in the prompt, word for word", () => {
  const doc = readFileSync(new URL("../docs/agent-api.md", import.meta.url), "utf8");
  const tools = binderTools(createToolEnv({ getActiveTools: () => [], setActiveTools: () => {} }));
  for (const tool of tools) {
    for (const text of [tool.description, tool.promptSnippet ?? "", ...(tool.promptGuidelines ?? [])]) expect(doc, tool.name).toContain(text);
  }
  expect(doc).toContain(CHILD_LINE);
});
