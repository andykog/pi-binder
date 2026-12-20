import { Type } from "typebox";
import { deriveCached, findingKey, lookupFinding } from "../derive.ts";
import { requireStep } from "../plan.ts";
import { BinderError } from "../store.ts";
import type { NewEvent } from "../store.ts";
import { severityText } from "../tui/style.ts";
import type { Palette } from "../tui/style.ts";
import type { ToolEnv } from "./context.ts";
import { clip } from "./format.ts";
import { authorText, count, detail, itemTitle, metaLine, rows, updateCall, updateResult } from "./render.ts";
import type { Item, ResultView } from "./render.ts";
import { ArtifactMovesSchema, ArtifactsField, AuthorField, CommitField, artifactLines, authorField, binderTool, joinLines, moveData, stringEnum } from "./shared.ts";
import { checkAction, checkArtifacts, checkAuthor, checkList, checkNote, checkTitle, compact, firstLine, forItem, isBlank, requireItem, titleOf } from "./validate.ts";

const FINDING_ACTIONS = ["block", "reply", "resolve", "cancel", "reopen"] as const;

const findingItem = Type.Object({
  title: Type.Optional(Type.String({ description: "Default: body's first line" })),
  body: Type.Optional(Type.String()),
  severity: Type.Optional(Type.String({ description: "As given: P1, nit, ..." })),
  file: Type.Optional(Type.String()),
  line: Type.Optional(Type.Integer()),
  step: Type.Optional(Type.Integer()),
  author: authorField("Required with source"),
  source: Type.Optional(Type.String({ description: 'Outside feedback: "github", ...' })),
  external_id: Type.Optional(Type.String({ description: "Dedupe key, with source" })),
  url: Type.Optional(Type.String()),
  thread: Type.Optional(Type.String({ description: "Groups a conversation" })),
  artifacts: ArtifactsField,
});

/** One row per finding: severity, title, place; dim when it was already recorded. */
function findingRows(r: ResultView, p: Palette): string {
  const items: Record<string, unknown>[] = Array.isArray(r.args.findings) ? r.args.findings : [];
  const recorded = new Set<string>(r.data.recorded ?? []);
  return rows(
    items.map((item, i): Item => {
      const severity = typeof item.severity === "string" && item.severity.trim() ? `${severityText(p, item.severity.trim())} ` : "";
      const place = typeof item.file === "string" ? p.fg("dim", ` ${item.file}${typeof item.line === "number" ? `:${item.line}` : ""}`) : "";
      // Outside feedback names who wrote it on the row; any other author waits for the detail.
      const author = authorText(item.author ?? r.args.author, item.source);
      const outside = isBlank(item.source as string | undefined) ? undefined : author;
      const by = outside ? p.fg("accent", ` · ${outside}`) : "";
      const id: unknown = r.data.ids?.[i];
      const known = typeof id === "string" && recorded.has(id) ? p.fg("dim", " · already recorded") : "";
      return {
        row: `${severity}${clip(itemTitle(item), 80)}${place}${by}${known}`,
        detail: [
          ...detail(item.body, p, isBlank(item.title as string | undefined)),
          ...metaLine([outside ? undefined : author && `by ${author}`, typeof item.step === "number" ? `step ${item.step}` : undefined, item.url as string | undefined], p),
        ],
      };
    }),
    "finding",
    r,
  );
}

export const findingTools = (env: ToolEnv) => [
  binderTool(env, {
    name: "binder_add_findings",
    label: "Binder: add findings",
    description: "Record review findings and outside feedback (PR comments, ...), in a batch.",
    promptGuidelines: ["Record review findings with binder_add_findings as soon as they exist."],
    parameters: Type.Object({
      findings: Type.Array(findingItem),
      author: authorField("The reviewer"),
    }),
    outputSchema: Type.Object({
      ids: Type.Array(Type.String(), { description: "One id per item, in input order" }),
      recorded: Type.Array(Type.String(), { description: "Ids that were already recorded (same source + external_id)" }),
      edited: Type.Array(Type.String(), { description: "Ids whose body changed (a new version was stored)" }),
      artifacts: ArtifactMovesSchema,
    }),
    display: { call: (a, p) => count(a.findings, "finding", p), result: findingRows },
    run(call, p) {
      const items = checkList(p.findings, "findings");
      const batchAuthor = checkAuthor(p.author);
      const d = deriveCached(call.binder.events());

      type Ref = { existing: string } | { index: number };
      interface Planned {
        ref: Ref;
        recorded: boolean;
        edited: boolean;
        /** Artifacts that were given but not stored, because nothing new was written. */
        skipped: string[];
      }
      const events: NewEvent[] = [];
      const planned: Planned[] = [];
      /** `source` + `external_id` pairs already seen in this batch: the item they name and its newest body. */
      const inBatch = new Map<string, { ref: Ref; body: string }>();

      items.forEach((item, i) => {
        forItem("finding", i, items.length, () => {
          const body = isBlank(item.body) ? undefined : item.body;
          const title = checkTitle(item.title) ?? firstLine(body);
          if (title === undefined) throw new BinderError("a finding needs a title or a body");
          const author = checkAuthor(item.author) ?? batchAuthor;
          const source = isBlank(item.source) ? undefined : item.source!.trim();
          if (source !== undefined && (author === undefined || isBlank(author.name))) {
            throw new BinderError(
              `a finding with source "${source}" is feedback from outside: set author to the one who wrote it, with a name (for example "human:alice")`,
            );
          }
          if (item.line !== undefined && (!Number.isInteger(item.line) || item.line < 1)) throw new BinderError("line must be a whole number, 1 or more");
          const step = item.step;
          const artifacts = checkArtifacts(item.artifacts);

          const externalId = isBlank(item.external_id) ? undefined : item.external_id!.trim();
          const event: NewEvent = {
            type: "finding",
            ...compact({
              title,
              body,
              severity: item.severity?.trim(),
              file: item.file?.trim(),
              line: item.line,
              step,
              source,
              external_id: externalId,
              url: item.url?.trim(),
              thread: item.thread?.trim(),
            }),
            ...(artifacts ? { artifacts } : {}),
            ...(author ? { author } : {}),
          };

          // A known source + external_id is the same finding: same body returns its id, a changed body is a new version.
          const key = findingKey({ source, external_id: externalId });
          let known = key === undefined ? undefined : inBatch.get(key);
          if (!known && key !== undefined) {
            const hit = lookupFinding(d, { source, external_id: externalId, body });
            if (hit) known = { ref: { existing: hit.finding.id }, body: (hit.finding.latest.body as string | undefined) ?? "" };
          }
          if (known && known.body === (body ?? "")) {
            planned.push({ ref: known.ref, recorded: true, edited: false, skipped: (artifacts ?? []).map((a) => a.path) });
            return;
          }
          if (step !== undefined) requireStep(call.plan, step, d);
          events.push(event);
          const ref: Ref = known ? known.ref : { index: events.length - 1 };
          if (key !== undefined) {
            if (known) known.body = body ?? "";
            inBatch.set(key, known ?? { ref, body: body ?? "" });
          }
          planned.push({ ref, recorded: known !== undefined, edited: known !== undefined, skipped: [] });
        });
      });

      const results = call.binder.appendMany(events);
      const idOf = (ref: Ref) => ("existing" in ref ? ref.existing : results[ref.index]!.event.id);
      const ids = planned.map((x) => idOf(x.ref));
      const lines = planned.map((x, i) => `${ids[i]}${x.recorded ? ` already recorded${x.edited ? " (edited)" : ""}` : ""}`);
      const moves = results.flatMap((r) => r.moves);
      const skipped = planned.flatMap((x) => x.skipped).map((path) => `${path} not stored: the finding was already recorded and nothing changed`);
      return {
        text: joinLines([...lines, ...artifactLines(moves), ...skipped]),
        data: {
          ids,
          recorded: ids.filter((_, i) => planned[i]!.recorded),
          edited: ids.filter((_, i) => planned[i]!.edited),
          artifacts: moveData(moves),
        },
      };
    },
  }),

  binderTool(env, {
    name: "binder_update_finding",
    label: "Binder: update finding",
    description: "Change a finding. reply: adds to its thread; resolve: fixed; cancel: won't fix, invalid or duplicate.",
    promptGuidelines: ["Close every finding with binder_update_finding: resolve, or cancel with a note saying why."],
    parameters: Type.Object({
      id: Type.String({ description: "fnd_…" }),
      action: stringEnum(FINDING_ACTIONS),
      note: Type.Optional(Type.String({ description: "Required for block, reply and cancel" })),
      commit: CommitField,
      author: AuthorField,
      artifacts: ArtifactsField,
    }),
    outputSchema: Type.Object({ id: Type.String({ description: "The id of the update" }), artifacts: ArtifactMovesSchema }),
    display: {
      call: (a, p) => updateCall(a.id, a.action, a.note, p),
      result: updateResult,
    },
    run(call, p) {
      const action = checkAction(p.action, FINDING_ACTIONS, "a finding");
      const d = deriveCached(call.binder.events());
      const finding = requireItem(d, p.id, "finding");
      const note = checkNote(p.note, action, ["block", "reply", "cancel"], "a finding: say " + (action === "block" ? "what it waits for" : action === "reply" ? "what you reply" : "why"));
      const artifacts = checkArtifacts(p.artifacts);
      const author = checkAuthor(p.author);
      const { event, moves } = call.binder.append({
        type: "update",
        about: finding.id,
        action,
        ...compact({ note, commit: p.commit?.trim() }),
        ...(artifacts ? { artifacts } : {}),
        ...(author ? { author } : {}),
      });
      return { text: joinLines(["Saved.", ...artifactLines(moves)]), data: { id: event.id, artifacts: moveData(moves) }, view: { title: titleOf("latest" in finding ? finding.latest : finding.event) } };
    },
  }),
];
