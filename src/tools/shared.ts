import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { Static, TSchema } from "typebox";
import { describeArtifactMove } from "../store.ts";
import type { ArtifactMove } from "../store.ts";
import { openCall } from "./context.ts";
import type { Call, ToolEnv } from "./context.ts";
import { toolRenderers } from "./render.ts";
import type { ToolDisplay } from "./render.ts";

// ---------------------------------------------------------------------------------------------------------------------
// Schema pieces shared by the tools

/** A plain `{type: "string", enum}` schema (what pi-ai's `StringEnum` makes, but typed for typebox's `Static`). */
export const stringEnum = <T extends readonly string[]>(values: T, description?: string) =>
  Type.Unsafe<T[number]>({ type: "string", enum: [...values], ...(description ? { description } : {}) });

/** An author as `kind:name`; `checkAuthor` parses it. */
export const authorField = (description: string) =>
  Type.Optional(Type.String({ description: `${description}. "agent:reviewer", "bot:ci", "human:alice", or "human" (the user)` }));

export const AuthorField = authorField("Default: you");

export const ArtifactsField = Type.Optional(
  Type.Array(
    Type.Object({
      path: Type.String({ description: "Untracked file; moved into the binder" }),
      caption: Type.Optional(Type.String()),
    }),
  ),
);

/** A `body`: the viewer renders it as Markdown, and the one word tells the agent so. */
export const bodyField = (description?: string) => Type.Optional(Type.String({ description: description ? `Markdown. ${description}` : "Markdown" }));

export const CommitField = Type.Optional(Type.String({ description: "Default: HEAD" }));

/** The `structuredContent` of tools that write artifacts. */
export const ArtifactMovesSchema = Type.Array(
  Type.Object({ from: Type.String(), to: Type.String(), mode: stringEnum(["move", "copy"] as const) }),
  { description: "Artifacts placed in the binder" },
);

// ---------------------------------------------------------------------------------------------------------------------
// Results

export interface ToolOutput {
  /** The short text for the agent. */
  text: string;
  /** The full data: `details` and `structuredContent`. */
  data: unknown;
  /** For the chat only (`details.view`), not sent to the agent: a diff, a title. */
  view?: Record<string, unknown>;
}

/** Artifact lines go after the text of a write tool. */
export function artifactLines(moves: readonly ArtifactMove[]): string[] {
  return moves.map(describeArtifactMove);
}

export const moveData = (moves: readonly ArtifactMove[]) => moves.map(({ from, to, mode }) => ({ from, to, mode }));

export function joinLines(lines: readonly string[]): string {
  return lines.join("\n");
}

/** Removes `undefined` (not allowed in JSON) from data that goes to `structuredContent`. */
export function plainJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// ---------------------------------------------------------------------------------------------------------------------
// Tool definitions

export interface ToolSpec<P extends TSchema> {
  name: string;
  label: string;
  description: string;
  /** Only for a tool whose `<tools>` line says something its description doesn't (`binder_enable`). */
  promptSnippet?: string;
  promptGuidelines?: string[];
  parameters: P;
  /** Schema of `data`. */
  outputSchema: TSchema;
  /** How the chat shows the call and its result. */
  display?: ToolDisplay<Static<P>>;
  /** Throws `BinderError` (a message for the agent) when the call can't be done. */
  run(call: Call, params: Static<P>): ToolOutput;
}

/** A Pi tool definition for a binder tool. The binder is resolved on every call from the calling session. */
export function binderTool<P extends TSchema>(env: ToolEnv, spec: ToolSpec<P>): ToolDefinition<any, unknown> {
  return {
    name: spec.name,
    label: spec.label,
    description: spec.description,
    ...(spec.promptSnippet ? { promptSnippet: spec.promptSnippet } : {}),
    ...(spec.promptGuidelines && spec.promptGuidelines.length > 0 ? { promptGuidelines: spec.promptGuidelines } : {}),
    parameters: spec.parameters,
    outputSchema: spec.outputSchema,
    defaultActive: spec.name === "binder_enable",
    ...toolRenderers(spec.label, spec.display),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const out = spec.run(openCall(env, ctx), params as Static<P>);
      return {
        content: [{ type: "text", text: out.text }],
        details: out.view ? { ...(out.data as object), view: out.view } : out.data,
        structuredContent: plainJson(out.data) as never,
      };
    },
  };
}
