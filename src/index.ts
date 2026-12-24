import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerHooks } from "./hooks.ts";
import { registerBinderCommand } from "./tui/command.ts";
import { binderTools } from "./pi/tool.ts";
import { createToolEnv } from "./tools/index.ts";
import type { PiEnv } from "./tools/index.ts";

/** `env` is for tests, which share one with the tool calls; Pi passes only `pi`. */
export default function piBinder(pi: ExtensionAPI, env: PiEnv = createToolEnv(pi)): void {
  // `binder_enable` is active; the other tools are registered inactive (see pi/tool.ts).
  for (const tool of binderTools(env)) pi.registerTool(tool);

  // Auto-enable, status messages after compaction and resume, the child line, the open-items message.
  registerHooks(pi, env);

  // The /binder viewer.
  registerBinderCommand(pi, env);
}
