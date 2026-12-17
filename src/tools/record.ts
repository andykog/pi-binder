import { Type } from "typebox";
import { RECORD_TYPES, derive } from "../derive.ts";
import { requireStep } from "../plan.ts";
import { BinderError, idKind } from "../store.ts";
import type { NewEvent } from "../store.ts";
import type { ToolEnv } from "./context.ts";
import { ArtifactMovesSchema, ArtifactsField, AuthorField, artifactLines, binderTool, joinLines, moveData, stringEnum } from "./shared.ts";
import { checkArtifacts, checkAuthor, checkList, checkNote, checkTitle, compact, firstLine, forItem, isBlank, requireItem } from "./validate.ts";

/** `cites` holds event ids or `session:<session-id>#<entry-id>`. */
function checkCites(cites: string[] | undefined): string[] | undefined {
  if (cites === undefined || cites.length === 0) return undefined;
  for (const cite of cites) {
    const ok = typeof cite === "string" && (idKind(cite) !== undefined || /^session:[^#\s]+#\S+$/.test(cite));
    if (!ok) throw new BinderError(`cites: "${cite}" is not an event id (fnd_…, rec_…) or session:<session-id>#<entry-id>`);
  }
  return cites;
}

export const recordTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_add_records",
    label: "Binder: add records",
    description:
      "Record requirements, decisions, notes, reports and deviations from the plan, in a batch. Returns one id per item, in input order. A deviation is work that differs from the plan without changing the rest of it: a step done differently, or work that no step covers.",
    promptSnippet: "Record requirements, decisions, notes, reports and deviations from the plan",
    promptGuidelines: [
      'When you did a step differently from the plan, or did work that no step covers, and the rest of the plan still holds, call binder_add_records with `type: "deviation"` (planned, done, why).',
    ],
    parameters: Type.Object({
      records: Type.Array(
        Type.Object({
          type: stringEnum(RECORD_TYPES),
          step: Type.Optional(Type.Integer({ description: "Deviation only: the step number of the current plan it differs from" })),
          title: Type.Optional(Type.String({ description: "One line" })),
          body: Type.Optional(Type.String({ description: "At least one of title and body" })),
          replaces: Type.Optional(Type.String({ description: "The record this one corrects (rec_…)" })),
          cites: Type.Optional(Type.Array(Type.String(), { description: "Event ids or session:<session-id>#<entry-id>" })),
          artifacts: ArtifactsField,
        }),
      ),
      author: AuthorField,
    }),
    outputSchema: Type.Object({ ids: Type.Array(Type.String(), { description: "One id per item, in input order" }), artifacts: ArtifactMovesSchema }),
    run(call, p) {
      const items = checkList(p.records, "records");
      const author = checkAuthor(p.author);
      const d = derive(call.binder.events());
      const events = items.map((item, i) =>
        forItem("record", i, items.length, (): NewEvent => {
          const title = checkTitle(item.title);
          const body = isBlank(item.body) ? undefined : item.body;
          if (title === undefined && firstLine(body) === undefined) throw new BinderError(`a ${item.type} needs a title or a body`);
          if (item.step !== undefined) {
            if (item.type !== "deviation") throw new BinderError("step is for type deviation only: the step it differs from");
            requireStep(call.plan, item.step, d);
          }
          const replaces = isBlank(item.replaces) ? undefined : requireItem(d, item.replaces!.trim(), "record", "reference").id;
          const cites = checkCites(item.cites);
          const artifacts = checkArtifacts(item.artifacts);
          return {
            type: item.type,
            ...compact({ step: item.step, title, body, replaces }),
            ...(cites ? { cites } : {}),
            ...(artifacts ? { artifacts } : {}),
            ...(author ? { author } : {}),
          };
        }),
      );
      const results = call.binder.appendMany(events);
      const moves = results.flatMap((r) => r.moves);
      const ids = results.map((r) => r.event.id);
      return { text: joinLines([...ids, ...artifactLines(moves)]), data: { ids, artifacts: moveData(moves) } };
    },
  }),

  binderTool(env, {
    name: "binder_update_record",
    label: "Binder: update record",
    description: "Cancel one record (requirement, decision, note, report or deviation). A note is needed. Returns Saved.",
    promptSnippet: "Cancel a requirement, decision, note, report or deviation",
    parameters: Type.Object({
      id: Type.String({ description: "A record id (rec_…)" }),
      action: stringEnum(["cancel"] as const),
      note: Type.String({ description: "Why it is cancelled" }),
      author: AuthorField,
    }),
    outputSchema: Type.Object({ id: Type.String({ description: "The id of the update" }) }),
    run(call, p) {
      const record = requireItem(derive(call.binder.events()), p.id, "record");
      const note = checkNote(p.note, "cancel", ["cancel"], "a record: say why");
      const author = checkAuthor(p.author);
      const { event } = call.binder.append({ type: "update", about: record.id, action: "cancel", note, ...(author ? { author } : {}) });
      return { text: "Saved.", data: { id: event.id } };
    },
  }),
];
