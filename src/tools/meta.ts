import { Type } from "typebox";
import { findSourceBinder } from "../plan.ts";
import { BinderError } from "../store.ts";
import type { ToolEnv } from "./context.ts";
import { binderTool, stringEnum } from "./shared.ts";
import { checkTitle, isBlank } from "./validate.ts";

/** The pull request number in a URL like `.../pull/42`, when there is one. */
export function prNumber(url: string): number | undefined {
  const match = /\/(?:pulls?|merge_requests|pull-requests)\/(\d+)/.exec(url);
  return match ? Number(match[1]) : undefined;
}

export const metaTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_set_meta",
    label: "Binder: set meta",
    description: "Set the binder's `pr` (URL), `title` (one line) or a `related` binder (any of its session ids). The latest value wins.",
    parameters: Type.Object({
      key: stringEnum(["pr", "title", "related"] as const),
      value: Type.String(),
    }),
    outputSchema: Type.Object({ key: Type.String(), value: Type.String({ description: "As stored; for related, the root session id" }) }),
    run(call, p) {
      if (p.key === "pr") {
        const url = p.value?.trim();
        if (isBlank(url)) throw new BinderError("pr needs the pull request URL");
        const number = prNumber(url);
        call.binder.append({ type: "meta", key: "pr", value: url, ...(number !== undefined ? { number } : {}) });
        return { text: "Saved.", data: { key: "pr", value: url } };
      }
      if (p.key === "title") {
        const title = checkTitle(p.value, "title", "");
        if (title === undefined) throw new BinderError("title is empty");
        call.binder.append({ type: "meta", key: "title", value: title });
        return { text: "Saved.", data: { key: "title", value: title } };
      }
      const rootId = findSourceBinder(p.value ?? "", call.lookup);
      if (rootId === call.binder.rootId) throw new BinderError("that is this session's own binder: give a session of another binder");
      call.binder.append({ type: "meta", key: "related", value: rootId });
      return { text: `Saved. Related binder: ${rootId}`, data: { key: "related", value: rootId } };
    },
  }),
];
