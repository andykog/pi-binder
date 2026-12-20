import { Type } from "typebox";
import { RECORD_TYPES, deriveCached } from "../derive.ts";
import { requireStep } from "../plan.ts";
import { BinderError, idKind } from "../store.ts";
import type { NewEvent } from "../store.ts";
import type { ToolEnv } from "./context.ts";
import { clip } from "./format.ts";
import { authorText, count, detail, metaLine, rows } from "./render.ts";
import { ArtifactMovesSchema, ArtifactsField, AuthorField, artifactLines, binderTool, joinLines, moveData, stringEnum } from "./shared.ts";
import { checkArtifacts, checkAuthor, checkList, checkTitle, compact, firstLine, forItem, isBlank, requireItem, titleOf } from "./validate.ts";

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
      "Record requirements, decisions, notes, deviations and PRs, in a batch. A deviation: a step done differently, or work no step covers; say planned, done, why. A pr: the pull or merge request you opened, with url.",
    promptGuidelines: ["Record requirements the user states, decisions worth keeping, deviations from the plan, and the PR you open with binder_add_records when they happen."],
    parameters: Type.Object({
      records: Type.Array(
        Type.Object({
          type: stringEnum(RECORD_TYPES),
          step: Type.Optional(Type.Integer({ description: "Deviation only: the step it differs from" })),
          title: Type.Optional(Type.String({ description: "Or body" })),
          url: Type.Optional(Type.String({ description: "pr only: the PR's URL" })),
          body: Type.Optional(Type.String()),
          replaces: Type.Optional(Type.String({ description: "rec_… it corrects" })),
          cites: Type.Optional(Type.Array(Type.String(), { description: "Event ids or session:<session-id>#<entry-id>" })),
          artifacts: ArtifactsField,
        }),
      ),
      author: AuthorField,
    }),
    outputSchema: Type.Object({ ids: Type.Array(Type.String(), { description: "One id per item, in input order" }), artifacts: ArtifactMovesSchema }),
    display: {
      call: (a, p) => count(a.records, "record", p),
      result(r, p) {
        const items: Record<string, unknown>[] = Array.isArray(r.args.records) ? r.args.records : [];
        const author = authorText(r.args.author, undefined);
        return rows(
          items.map((x) => {
            const titled = !isBlank(x.title as string | undefined);
            // A pr without title or body shows its url as the title.
            const url = titled || !isBlank(x.body as string | undefined) ? (x.url as string | undefined) : undefined;
            return {
              row: `${p.fg("muted", String(x.type ?? ""))} ${clip(titleOf(x), 80)}`,
              detail: [
                ...detail(x.body, p, !titled),
                ...metaLine(
                  [
                    author && `by ${author}`,
                    typeof x.step === "number" ? `step ${x.step}` : undefined,
                    typeof x.replaces === "string" ? `replaces ${x.replaces}` : undefined,
                    url,
                  ],
                  p,
                ),
              ],
            };
          }),
          "record",
          r,
        );
      },
    },
    run(call, p) {
      const items = checkList(p.records, "records");
      const author = checkAuthor(p.author);
      const d = deriveCached(call.binder.events());
      const events = items.map((item, i) =>
        forItem("record", i, items.length, (): NewEvent => {
          const title = checkTitle(item.title);
          const body = isBlank(item.body) ? undefined : item.body;
          const url = isBlank(item.url) ? undefined : item.url!.trim();
          if (item.type === "pr") {
            if (url === undefined || !/^https?:\/\/\S+$/.test(url)) throw new BinderError("a pr needs url: the http(s) URL of the pull or merge request");
          } else {
            if (url !== undefined) throw new BinderError("url is for type pr only");
            if (title === undefined && firstLine(body) === undefined) throw new BinderError(`a ${item.type} needs a title or a body`);
          }
          if (item.step !== undefined) {
            if (item.type !== "deviation") throw new BinderError("step is for type deviation only: the step it differs from");
            requireStep(call.plan, item.step, d);
          }
          const replaces = isBlank(item.replaces) ? undefined : requireItem(d, item.replaces!.trim(), "record", "reference").id;
          const cites = checkCites(item.cites);
          const artifacts = checkArtifacts(item.artifacts);
          return {
            type: item.type,
            ...compact({ step: item.step, title, body, url, replaces }),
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
];
