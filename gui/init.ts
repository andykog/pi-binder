import plugin from "@opencode/plugin";
import type { BinderAnswer, Failed, Methods } from "./api.ts";
import { drawPanel } from "./draw.ts";
import type { Outside } from "./draw.ts";
import type { Item } from "./rows.ts";
import { SessionPanel } from "./state.ts";

/** The desktop part of the OpenCode plugin: `/binder` and its panel. */

const PANEL = "main";
/**
 * How often the panel on screen asks the server for changes. Other processes write to a binder too (Pi, the terminal viewer), and the
 * server part doesn't hear of that, so it can't send an event.
 */
const REFRESH_MS = 1500;

export default plugin.defineWindow((ctx) => {
  const { Dialog, Layout, Server, System, Toast, Workspace } = ctx.services;
  const changed = ctx.CreateSignal<[]>();
  const panels = new Map<string, SessionPanel<Editor>>();
  /** The session whose panel was drawn last, and its folder. */
  let shown: { sessionId: string; directory: string } | undefined;
  let warned: string | undefined;

  function newPanel(sessionID: string, directory: string): SessionPanel<Editor> {
    async function call<M extends keyof Methods>(method: M, input: Methods[M]["input"]): Promise<Methods[M]["output"] | Failed> {
      try {
        const reply = await Server.RpcAsync("pi-binder", method, input, { directory });
        if (reply.ok) {
          const answer = reply.json.output as Methods[M]["output"] | Failed;
          warn((answer as Partial<BinderAnswer>).warning);
          return answer;
        }
        if (reply.status === 0) return { error: "The OpenCode server does not answer." };
        return { error: reply.json?.message ?? reply.error ?? `The OpenCode server answered with ${reply.status}.` };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    }
    const search = ctx.CreateEditor();
    const panel = new SessionPanel<Editor>(
      sessionID,
      {
        call,
        changed: () => changed.Fire(),
        confirm: (question) => Dialog.ConfirmAsync(question),
        newField: (text) => {
          const editor = ctx.CreateEditor(text);
          editor.KeyPressed.Connect(() => void panel.save());
          return editor;
        },
      },
      search,
    );
    search.Changed.Connect((text) => panel.setQuery(text));
    search.KeyPressed.Connect(() => search.SetText(""));
    return panel;
  }

  /** A problem in `pi-binder.json` is shown once. */
  function warn(text: string | undefined): void {
    if (text && text !== warned) Toast.Info("pi-binder", text);
    warned = text ?? warned;
  }

  /** Reads what the panel on screen shows again. */
  function refresh(): void {
    if (!shown || Layout.PanelState(PANEL) !== "visible") return;
    const { sessionId, directory } = shown;
    const panel = panels.get(sessionId) ?? newPanel(sessionId, directory);
    if (!panels.has(sessionId)) {
      panels.set(sessionId, panel);
      changed.Fire();
    }
    void panel.refresh();
  }

  const outside = (panel: SessionPanel<Editor>, sessionId: string, directory: string): Outside => {
    const copy = (path: string): void => {
      System.CopyText(path);
      Toast.Success("Path copied", path);
    };
    const reveal = Server.IsLocal() ? (path: string) => System.Reveal(path) : undefined;
    return {
      copy,
      reveal,
      open: ({ target }: Item) => {
        if (!target) return;
        if (target.type === "url") {
          // Not `file:` and the like, which could start a program.
          if (/^https?:\/\//i.test(target.url)) System.OpenExternal(target.url);
        } else if (target.type === "file") {
          // The app opens only files of the session's folder.
          const path = Workspace.Relative(target.path, directory);
          if (path !== null && path !== undefined) Workspace.OpenFile(sessionId, path, target.line !== undefined ? { startLine: target.line } : {});
          else if (reveal) reveal(target.path);
          else copy(target.path);
        } else panel.follow(target);
      },
    };
  };

  ctx.AddCommand({
    id: "open",
    title: "Toggle the binder",
    description: "Plan, findings, decisions and checks of this session",
    section: "session",
    bind: "mod+shift+b",
    slash: { name: "binder" },
    requiresSession: true,
    run: () => Layout.TogglePanel(PANEL),
  });

  ctx.AddPanel({
    id: PANEL,
    title: "Binder",
    description: "Plan, findings, decisions and checks of this session",
    icon: "checklist",
    mobile: { title: "Binder", order: 50, kind: "menu", icon: "checklist" },
    render: (view, props) => {
      if (shown?.sessionId !== props.sessionId) {
        shown = { sessionId: props.sessionId, directory: props.directory };
        panels.get(props.sessionId)?.enter();
        task.defer(refresh);
      }
      const panel = panels.get(props.sessionId);
      const version = `${props.sessionId}:${changed.Version()}`;
      return panel && drawPanel(view, panel, props, version, outside(panel, props.sessionId, props.directory));
    },
    onFocus: ({ sessionId }) => {
      panels.get(sessionId)?.enter();
      refresh();
    },
  });

  setInterval(refresh, REFRESH_MS);
});
