import type { Context } from "@opencode/plugin/tui/context";
import { SyntaxStyle } from "@opentui/core";
import type { RGBA } from "@opentui/core";
import type { Color } from "../../gui/rows.ts";

type Theme = Context["theme"];

/** The color of OpenCode's theme for one of the names that all viewers use. */
export function colorOf(theme: Theme, color: Color | undefined): RGBA {
  switch (color) {
    case "accent":
      return theme.hue.accent[200];
    case "success":
      return theme.text.feedback.success.base;
    case "warning":
      return theme.text.feedback.warning.base;
    case "error":
      return theme.text.feedback.error.base;
    case "muted":
      return theme.text.muted;
    case "dim":
      return theme.text.faint;
    case "mdLink":
      return theme.markdown.link;
    case "mdHeading":
      return theme.markdown.heading;
    default:
      return theme.text.base;
  }
}

/** How Markdown looks. OpenCode doesn't share its own style with plugins, so this is the part of it that a binder needs. The caller destroys it. */
export function markdownStyle(theme: Theme, owner: Context["renderer"]["nativeScene"]): SyntaxStyle {
  const { markdown, syntax, text } = theme;
  return SyntaxStyle.fromStyles(
    {
      default: { fg: text.base },
      "markup.heading": { fg: markdown.heading, bold: true },
      "markup.strong": { fg: markdown.strong, bold: true },
      "markup.italic": { fg: markdown.emphasis, italic: true },
      "markup.list": { fg: markdown.listItem },
      "markup.quote": { fg: markdown.blockQuote, italic: true },
      "markup.raw": { fg: markdown.code },
      "markup.link": { fg: markdown.link, underline: true },
      "markup.link.label": { fg: markdown.linkText, underline: true },
      "markup.strikethrough": { fg: text.muted },
      comment: { fg: syntax.comment, italic: true },
      string: { fg: syntax.string },
      number: { fg: syntax.number },
      constant: { fg: syntax.number },
      keyword: { fg: syntax.keyword },
      operator: { fg: syntax.operator },
      variable: { fg: syntax.variable },
      property: { fg: syntax.variable },
      function: { fg: syntax.function },
      type: { fg: syntax.type },
      punctuation: { fg: syntax.punctuation },
    },
    owner,
  );
}
