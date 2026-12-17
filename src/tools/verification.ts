import { Type } from "typebox";
import { derive } from "../derive.ts";
import { requireStep } from "../plan.ts";
import { BinderError } from "../store.ts";
import type { NewEvent } from "../store.ts";
import type { ToolEnv } from "./context.ts";
import { ArtifactMovesSchema, ArtifactsField, AuthorField, CommitField, artifactLines, binderTool, joinLines, moveData, stringEnum } from "./shared.ts";
import { checkArtifacts, checkAuthor, checkList, checkNote, checkTitle, compact, forItem, isBlank, requireItem } from "./validate.ts";

export const verificationTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_add_verifications",
    label: "Binder: add verifications",
    description:
      "Record checks that were run (tests, lint, a manual check) with their result, in a batch. Returns one id per item, in input order. A failed check that later passes is a new verification: the step shows the latest one.",
    promptSnippet: "Record the result of a check (tests, lint, manual check), also as evidence for a step",
    promptGuidelines: ["Attach evidence for a step (a screenshot, a log) to a verification with binder_add_verifications and `step`."],
    parameters: Type.Object({
      verifications: Type.Array(
        Type.Object({
          title: Type.String({ description: 'One line: what was checked, e.g. "npm test"' }),
          result: stringEnum(["pass", "fail", "blocked"] as const),
          body: Type.Optional(Type.String({ description: "Commands and short output" })),
          step: Type.Optional(Type.Integer({ description: "A step number of the current plan" })),
          commit: CommitField,
          artifacts: ArtifactsField,
        }),
      ),
      author: AuthorField,
    }),
    outputSchema: Type.Object({ ids: Type.Array(Type.String(), { description: "One id per item, in input order" }), artifacts: ArtifactMovesSchema }),
    run(call, p) {
      const items = checkList(p.verifications, "verifications");
      const author = checkAuthor(p.author);
      const d = derive(call.binder.events());
      const events = items.map((item, i) =>
        forItem("verification", i, items.length, (): NewEvent => {
          const title = checkTitle(item.title);
          if (title === undefined) throw new BinderError("a verification needs a title: what was checked");
          if (item.step !== undefined) requireStep(call.plan, item.step, d);
          const artifacts = checkArtifacts(item.artifacts);
          return {
            type: "verification",
            title,
            result: item.result,
            ...compact({ body: isBlank(item.body) ? undefined : item.body, step: item.step, commit: item.commit?.trim() }),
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
    name: "binder_update_verification",
    label: "Binder: update verification",
    description: "Cancel one verification whose result was wrong. A note is needed. Returns Saved.",
    promptSnippet: "Cancel a verification whose result was wrong",
    parameters: Type.Object({
      id: Type.String({ description: "A verification id (ver_…)" }),
      action: stringEnum(["cancel"] as const, "The result was wrong"),
      note: Type.String({ description: "Why the result was wrong" }),
      author: AuthorField,
    }),
    outputSchema: Type.Object({ id: Type.String({ description: "The id of the update" }) }),
    run(call, p) {
      const verification = requireItem(derive(call.binder.events()), p.id, "verification");
      const note = checkNote(p.note, "cancel", ["cancel"], "a verification: say why the result was wrong");
      const author = checkAuthor(p.author);
      const { event } = call.binder.append({ type: "update", about: verification.id, action: "cancel", note, ...(author ? { author } : {}) });
      return { text: "Saved.", data: { id: event.id } };
    },
  }),
];
