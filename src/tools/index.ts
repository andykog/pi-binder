import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { cancelTools } from "./cancel.ts";
import type { ToolEnv } from "./context.ts";
import { enableTools } from "./enable.ts";
import { findingTools } from "./finding.ts";
import { metaTools } from "./meta.ts";
import { planTools } from "./plan.ts";
import { readTools } from "./read.ts";
import { recordTools } from "./record.ts";
import { stepTools } from "./step.ts";
import { verificationTools } from "./verification.ts";

export { BINDER_TOOL_NAMES, enableBinderTools } from "./enable.ts";
export { createToolEnv, openCall, tryCall } from "./context.ts";
export type { Call, ToolEnv, ToolHost } from "./context.ts";

/** All fifteen tools: `binder_enable` is active by default, the other fourteen are registered inactive. */
export function binderTools(env: ToolEnv): ToolDefinition<any, any>[] {
  return [
    ...enableTools(env),
    ...planTools(env),
    ...stepTools(env),
    ...findingTools(env),
    ...verificationTools(env),
    ...recordTools(env),
    ...cancelTools(env),
    ...metaTools(env),
    ...readTools(env),
  ];
}
