import { renderDiff } from "@earendil-works/pi-coding-agent";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import type { Component } from "@earendil-works/pi-tui";
import { binderToolSpecs, openCall } from "../tools/index.ts";
import type { PiEnv, ToolEnv } from "../tools/index.ts";
import { enableTool } from "../tools/enable.ts";
import { plural } from "../tools/render.ts";
import type { ResultView, ToolDisplay } from "../tools/render.ts";
import { plainJson } from "../tools/shared.ts";
import type { ToolSpec } from "../tools/shared.ts";
import type { Palette } from "../view/style.ts";

/** The binder tools as Pi tools: how Pi runs them and shows them in the chat. */

function defaultResult(r: ResultView, p: Palette): string | undefined {
  const lines = r.text.split("\n");
  if (r.text.trim() === "") return undefined;
  const shown = r.expanded ? lines : lines.slice(0, 1);
  const out = shown.map((l) => p.fg("toolOutput", l));
  if (shown.length < lines.length) out.push(r.more(lines.length - shown.length));
  return out.join("\n");
}

const textOf = (content: readonly { type: string; text?: string }[] | undefined): string =>
  (content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");

/** The call line. */
export function callLine(label: string, display: ToolDisplay, args: unknown, p: Palette): string {
  const verb = label.replace(/^Binder:\s*/, "");
  const summary = display.call?.((args ?? {}) as object, p);
  return `${p.fg("toolTitle", p.bold(`binder ${verb}`))}${summary ? ` ${summary}` : ""}`;
}

/** The lines under the call, or undefined for none. */
export function resultBody(
  display: ToolDisplay,
  input: { content?: readonly { type: string; text?: string }[]; details?: unknown; args: unknown; expanded: boolean; isError: boolean },
  p: Palette,
  keyHint: (keybinding: "app.tools.expand", description: string) => string,
): string | undefined {
  const text = textOf(input.content);
  if (input.isError) return text ? p.fg("error", text) : undefined;
  const { view, ...data } = (input.details ?? {}) as Record<string, unknown>;
  const hint = (what: string) => `${p.fg("muted", `… (${what}, `)}${keyHint("app.tools.expand", "to expand")}${p.fg("muted", ")")}`;
  const more = (n: number, word = "line") => hint(plural(n, `more ${word}`));
  const r: ResultView = { text, data, view, args: (input.args ?? {}) as object, expanded: input.expanded, more, hint, diff: renderDiff };
  const body = display.result ? display.result(r, p) : defaultResult(r, p);
  const artifacts = Array.isArray(data.artifacts) ? data.artifacts.length : 0;
  const lines = [body, artifacts > 0 ? p.fg("muted", `${plural(artifacts, "artifact")} stored`) : undefined].filter((l) => l !== undefined && l !== "");
  return lines.length > 0 ? lines.join("\n") : undefined;
}

function textComponent(last: Component | undefined, text: string): Text {
  const component = last instanceof Text ? last : new Text("", 0, 0);
  component.setText(text);
  return component;
}

/** Pi's `renderCall` and `renderResult` for a binder tool. */
export function toolRenderers(label: string, display: ToolDisplay = {}): Pick<ToolDefinition<any, unknown>, "renderCall" | "renderResult"> {
  return {
    renderCall: (args, theme, ctx) => textComponent(ctx.lastComponent, callLine(label, display, args, theme)),
    renderResult(result, { expanded }, theme, ctx) {
      const body = resultBody(display, { content: result.content as never, details: result.details, args: ctx.args, expanded, isError: ctx.isError }, theme, ctx.keyHint);
      return body === undefined ? new Container() : textComponent(ctx.lastComponent, `\n${body}`);
    },
  };
}

/** A Pi tool definition for a binder tool. The binder is resolved on every call from the calling session. */
function piTool(env: ToolEnv, spec: ToolSpec): ToolDefinition<any, any> {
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
      const out = spec.run(openCall(env, ctx), params);
      return {
        content: [{ type: "text", text: out.text }],
        details: out.view ? { ...(out.data as object), view: out.view } : out.data,
        structuredContent: plainJson(out.data) as never,
      };
    },
  };
}

/** All binder tools: `binder_enable` is active by default, the others are registered inactive. */
export function binderTools(env: PiEnv): ToolDefinition<any, any>[] {
  return [enableTool(env.pi), ...binderToolSpecs].map((spec) => piTool(env, spec));
}
