import type { ToolEditor } from "@opencode/plugin/promise/tool";
import { binderToolSpecs } from "../tools/index.ts";
import type { Call } from "../tools/index.ts";

/** What a tool call knows about where it comes from. */
export interface ToolCaller {
  sessionID: string;
  agent: string;
  messageID: string;
}

type OpencodeTool = Parameters<ToolEditor["add"]>[0];

/** The binder tools as OpenCode tools. The binder is resolved on every call from the calling session. OpenCode checks the input against the schema. */
export function opencodeTools(open: (caller: ToolCaller) => Promise<Call>): OpencodeTool[] {
  return binderToolSpecs.map((spec) => ({
    name: spec.name,
    description: spec.description,
    input: spec.parameters,
    // Direct tools, as in Pi: the agent uses them often, and one at a time.
    options: { codemode: false },
    execute: async (input: unknown, context: ToolCaller) => ({ content: spec.run(await open(context), input).text }),
  }));
}

/** The usage rules of the binder tools that a request has, for its system prompt; undefined when it has none. Pi adds them itself. */
export function toolRules(has: (name: string) => boolean): string | undefined {
  const specs = binderToolSpecs.filter((spec) => has(spec.name));
  if (specs.length === 0) return undefined;
  const rules = [...new Set(specs.flatMap((spec) => spec.promptGuidelines ?? []))];
  return `# Binder\n\n${rules.map((rule) => `- ${rule}`).join("\n")}`;
}
