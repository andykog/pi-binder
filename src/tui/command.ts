import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { KeyId, OverlayHandle } from "@earendil-works/pi-tui";
import { listBinders, matchBinders } from "../view/model.ts";
import { openCall } from "../tools/index.ts";
import type { Call, ToolEnv, ToolHost } from "../tools/index.ts";
import { buildStatus } from "../tools/read.ts";
import type { SessionLink } from "../view/actions.ts";
import { refreshFooterStatus } from "./status.ts";
import type { StatusHost } from "./status.ts";
import { BinderViewer } from "./viewer.ts";
import type { Start } from "./viewer.ts";

/**
 * What `/binder [id or search]` opens:
 * - no argument: the current session's binder, or the list with a line that says there is none;
 * - an argument: that binder when exactly one matches, otherwise the list filtered by it.
 */
export function chooseStart(args: string, storageDir: string, currentRootId: string | undefined): Start {
  const query = args.trim();
  if (query === "") {
    return currentRootId !== undefined ? { view: "binder", rootId: currentRootId } : { view: "list", notice: "This session has no binder yet." };
  }
  const matches = matchBinders(listBinders(storageDir, currentRootId), query);
  return matches.length === 1 ? { view: "binder", rootId: matches[0]!.rootId } : { view: "list", query };
}

/** The text for a session without a TUI: `binder_status`, or why there is none. */
export function statusText(call: Call | undefined, problem: string | undefined): string {
  if (!call) return problem ?? "This session has no binder.";
  return call.binder.exists() ? buildStatus(call.binder).text : "This session has no binder yet.";
}

/** What the viewer uses of Pi's `ExtensionAPI`: the message to the agent after a plan edit, and Pi's editor setting. */
export type CommandPi = Pick<ExtensionAPI, "registerCommand" | "registerShortcut" | "sendMessage" | "getSettings">;

export async function runBinderCommand(env: ToolEnv, args: string, ctx: ExtensionContext, pi?: Pick<CommandPi, "sendMessage" | "getSettings">): Promise<void> {
  const host = ctx as unknown as ToolHost;
  let call: Call | undefined;
  let problem: string | undefined;
  try {
    call = openCall(env, host);
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  }

  if (ctx.mode !== "tui") {
    // No UI to open. RPC mode shows a notification; print mode writes to stdout; JSON mode keeps stdout for its
    // event stream, so the text goes to stderr.
    const text = statusText(call, problem);
    if (ctx.hasUI) ctx.ui.notify(text, "info");
    else if (ctx.mode === "print") process.stdout.write(`${text}\n`);
    else process.stderr.write(`${text}\n`);
    return;
  }

  const storageDir = () => env.config().config.storageDir;
  const currentRootId = call?.binder.exists() ? call.session.rootId : undefined;
  const start = chooseStart(args, storageDir(), currentRootId);
  let handle: OverlayHandle | undefined;
  // Dialogs draw below a focused overlay: hide it while one is on screen, then show it and take the keys back.
  const confirm = async (title: string, message: string): Promise<boolean> => {
    handle?.setHidden(true);
    try {
      return await ctx.ui.confirm(title, message);
    } finally {
      handle?.setHidden(false);
      handle?.focus();
    }
  };
  const session: SessionLink = {
    call: () => openCall(env, host),
    send: (customType, content) => pi?.sendMessage({ customType, content, display: true }, { deliverAs: "nextTurn" }),
    confirm,
    piEditor: () => pi?.getSettings().externalEditor,
  };
  await ctx.ui.custom<void>(
    (tui, theme, keybindings, done) =>
      new BinderViewer(
        {
          tui,
          palette: theme,
          keybindings,
          markdownTheme: getMarkdownTheme(),
          storageDir,
          lastTabs: env.lastTabs,
          defaultTab: () => env.config().config.defaultTab,
          currentRootId,
          editor: () => env.config().config.editor,
          session,
        },
        () => done(),
        start,
      ),
    // About 90% of the terminal, focused; the viewer sizes itself from `tui.terminal.rows`.
    { overlay: true, overlayOptions: { anchor: "center", width: "90%", maxHeight: "90%" }, onHandle: (h) => (handle = h) },
  );
  // The user may have edited the plan in the viewer.
  refreshFooterStatus(env, ctx as unknown as StatusHost);
}

export function registerBinderCommand(pi: CommandPi, env: ToolEnv): void {
  pi.registerCommand("binder", {
    description: "Open the binder viewer: /binder [session id or search]",
    handler: (args, ctx) => runBinderCommand(env, args, ctx, pi),
  });
  // The config `shortcut` (default ctrl+alt+b, free in Pi's default keys) opens /binder with no argument.
  const shortcut = env.config().config.shortcut;
  if (shortcut === false) return;
  pi.registerShortcut(shortcut as KeyId, {
    description: "Open the binder viewer (/binder)",
    handler: (ctx) => runBinderCommand(env, "", ctx, pi),
  });
}
