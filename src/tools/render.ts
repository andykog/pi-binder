import { renderDiff } from "@earendil-works/pi-coding-agent";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import type { Component } from "@earendil-works/pi-tui";
import type { Palette } from "../tui/style.ts";
import { clip } from "./format.ts";

/**
 * How the chat shows a binder tool call: `binder <verb>` and a summary of the arguments, then a short result. Plain
 * string functions, so tests need no TUI. The arguments can be partial: the call is drawn while they stream in.
 */
export interface ToolDisplay<A = any> {
  /** What follows `binder <verb>`. */
  call?(args: Partial<A>, p: Palette): string | undefined;
  /** The lines under the call. Default: the first line of the text, all of it when expanded. */
  result?(r: ResultView<A>, p: Palette): string | undefined;
}

export interface ResultView<A = any> {
  /** The text for the agent. */
  text: string;
  /** The tool's data (`details` without `view`). */
  data: any;
  /** What the tool keeps for the chat only (`details.view`); missing in results stored before it existed. */
  view: any;
  args: Partial<A>;
  expanded: boolean;
  /** `… (12 more lines, ctrl+o to expand)` */
  more(count: number): string;
}

/** Rows shown of a batch (findings, verifications, records) while collapsed. */
const BATCH_ROWS = 5;
/** Diff rows of a new plan (the whole document) shown while collapsed. */
const NEW_PLAN_ROWS = 12;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

export const count = (list: unknown, word: string, p: Palette): string | undefined =>
  Array.isArray(list) && list.length > 0 ? p.fg("muted", plural(list.length, word)) : undefined;

const ACTION_COLORS: Record<string, "success" | "warning" | "accent" | "muted"> = {
  start: "accent",
  resolve: "success",
  block: "warning",
  reply: "accent",
  cancel: "muted",
  reopen: "accent",
};

/** `fnd_… → resolve  note`: the call of a status change. */
export function updateCall(target: string | undefined, action: unknown, note: unknown, p: Palette): string {
  const parts = [p.fg("accent", target ?? "…")];
  if (typeof action === "string") parts.push(p.fg("muted", "→"), p.fg(ACTION_COLORS[action] ?? "muted", action));
  if (typeof note === "string" && note.trim() !== "") parts.push(p.fg("dim", clip(note, 80)));
  return parts.join(" ");
}

/** One row per item; collapsed, the first few and a count of the rest. */
export function rows(lines: readonly string[], r: Pick<ResultView, "expanded" | "more">): string {
  if (r.expanded || lines.length <= BATCH_ROWS + 1) return lines.join("\n");
  return [...lines.slice(0, BATCH_ROWS), r.more(lines.length - BATCH_ROWS)].join("\n");
}

/** The diff of a plan write; a new plan (its whole document) is cut while collapsed, an edit never is. */
export function planDiff(view: { diff?: string; created?: boolean } | undefined, r: Pick<ResultView, "expanded" | "more">, p: Palette): string | undefined {
  if (typeof view?.diff !== "string") return undefined;
  if (view.diff === "") return p.fg("dim", "No changes.");
  const lines = renderDiff(view.diff).split("\n");
  if (!view.created || r.expanded || lines.length <= NEW_PLAN_ROWS + 1) return lines.join("\n");
  return [...lines.slice(0, NEW_PLAN_ROWS), r.more(lines.length - NEW_PLAN_ROWS)].join("\n");
}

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
  const more = (n: number) => `${p.fg("muted", `… (${plural(n, "more line")}, `)}${keyHint("app.tools.expand", "to expand")}${p.fg("muted", ")")}`;
  const r: ResultView = { text, data, view, args: (input.args ?? {}) as object, expanded: input.expanded, more };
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
