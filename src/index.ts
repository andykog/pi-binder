import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerHooks } from "./hooks.ts";
import { registerBinderCommand } from "./tui/command.ts";
import { binderTools, createToolEnv } from "./tools/index.ts";
import type { ToolEnv } from "./tools/index.ts";

/** `env` is for tests, which share one with the tool calls; Pi passes only `pi`. */
export default function piBinder(pi: ExtensionAPI, env: ToolEnv = createToolEnv(pi)): void {
  // `binder_enable` is active; the other fourteen tools are registered inactive (see tools/index.ts).
  for (const tool of binderTools(env)) pi.registerTool(tool);

  // Auto-enable, status messages after compaction and resume, the child line, the open-items message.
  registerHooks(pi, env);

  // The /binder viewer.
  registerBinderCommand(pi, env);
}
