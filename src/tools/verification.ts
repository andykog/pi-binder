import { Type } from "typebox";
import { deriveCached } from "../derive.ts";
import { requireStep } from "../plan.ts";
import { BinderError } from "../store.ts";
import type { NewEvent } from "../store.ts";
import type { ToolEnv } from "./context.ts";
import { clip } from "./format.ts";
import { authorText, count, detail, metaLine, rows } from "./render.ts";
import { ArtifactMovesSchema, ArtifactsField, AuthorField, CommitField, artifactLines, binderTool, joinLines, moveData, stringEnum } from "./shared.ts";
import { checkArtifacts, checkAuthor, checkList, checkTitle, compact, forItem, isBlank } from "./validate.ts";

export const verificationTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_add_verifications",
    label: "Binder: add verifications",
    description:
      "Record checks run (tests, lint, manual) and their results, in a batch. A re-run is a new verification.",
    promptGuidelines: ["Record checks you ran with binder_add_verifications as soon as they finish. Attach the evidence files you make (logs, screenshots, videos) as `artifacts`."],
    parameters: Type.Object({
      verifications: Type.Array(
        Type.Object({
          title: Type.String({ description: 'What was checked, e.g. "npm test"' }),
          result: stringEnum(["pass", "fail", "blocked"] as const),
          body: Type.Optional(Type.String({ description: "Commands and short output" })),
          step: Type.Optional(Type.Integer()),
          commit: CommitField,
          artifacts: ArtifactsField,
        }),
      ),
      author: AuthorField,
    }),
    outputSchema: Type.Object({ ids: Type.Array(Type.String(), { description: "One id per item, in input order" }), artifacts: ArtifactMovesSchema }),
    display: {
      call: (a, p) => count(a.verifications, "check", p),
      result(r, p) {
        const marks = { pass: p.fg("success", "✓"), fail: p.fg("error", "✗"), blocked: p.fg("warning", "!") } as Record<string, string>;
        const items: Record<string, unknown>[] = Array.isArray(r.args.verifications) ? r.args.verifications : [];
        const author = authorText(r.args.author, undefined);
        return rows(
          items.map((v) => ({
            row: `${marks[v.result as string] ?? "?"} ${clip(typeof v.title === "string" ? v.title : "", 80)}`,
            detail: [
              ...detail(v.body, p),
              ...metaLine([author && `by ${author}`, typeof v.step === "number" ? `step ${v.step}` : undefined, typeof v.commit === "string" ? `commit ${v.commit}` : undefined], p),
            ],
          })),
          "check",
          r,
        );
      },
    },
    run(call, p) {
      const items = checkList(p.verifications, "verifications");
      const author = checkAuthor(p.author);
      const d = deriveCached(call.binder.events());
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
];
