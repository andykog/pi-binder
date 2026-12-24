import { cancelTools } from "./cancel.ts";
import { findingTools } from "./finding.ts";
import { planTools } from "./plan.ts";
import { readTools } from "./read.ts";
import { recordTools } from "./record.ts";
import type { ToolSpec } from "./shared.ts";
import { stepTools } from "./step.ts";
import { verificationTools } from "./verification.ts";

export { BINDER_TOOL_NAMES, enableBinderTools } from "./enable.ts";
export { createToolEnv, openCall, tryCall } from "./context.ts";
export type { Call, PiEnv, ToolEnv, ToolHost } from "./context.ts";

/** The binder tools of both hosts: all but `binder_enable`, which only Pi has. */
export const binderToolSpecs: ToolSpec[] = [
  ...planTools,
  ...stepTools,
  ...findingTools,
  ...verificationTools,
  ...recordTools,
  ...cancelTools,
  ...readTools,
];
