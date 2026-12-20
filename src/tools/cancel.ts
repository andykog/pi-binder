import { Type } from "typebox";
import { deriveCached } from "../derive.ts";
import { idKind } from "../store.ts";
import type { ToolEnv } from "./context.ts";
import { updateCall } from "./render.ts";
import { binderTool } from "./shared.ts";
import { checkNote, requireItem, titleOf } from "./validate.ts";

export const cancelTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_cancel",
    label: "Binder: cancel",
    description: "Cancel a verification whose result was wrong, or a record that no longer holds.",
    parameters: Type.Object({
      id: Type.String({ description: "ver_… or rec_…" }),
      note: Type.String(),
    }),
    outputSchema: Type.Object({ id: Type.String({ description: "The id of the update" }) }),
    display: {
      call: (a, p) => updateCall(a.id, "cancel", a.note, p),
      result: (r, p) => (typeof r.view?.title === "string" ? p.fg("muted", r.view.title) : undefined),
    },
    run(call, p) {
      // Any other id gets requireItem's error for a record, which names the right tool.
      const kind = idKind(p.id) === "verification" ? "verification" : "record";
      const item = requireItem(deriveCached(call.binder.events()), p.id, kind);
      const note = checkNote(p.note, "cancel", ["cancel"], `a ${kind}: say why`);
      const { event } = call.binder.append({ type: "update", about: item.id, action: "cancel", note });
      return { text: "Saved.", data: { id: event.id }, view: { title: titleOf(item.event) } };
    },
  }),
];
