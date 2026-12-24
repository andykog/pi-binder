import type { Plugin } from "@opencode/plugin/tui";
import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { deriveCached } from "../derive.ts";
import { binderDir, readEvents } from "../store.ts";
import { newToolEnv } from "../tools/context.ts";
import { statusSlots } from "../view/labels.ts";
import { factsOf } from "../view/model.ts";
import { BinderRpc, viewerProblem, whereHere } from "./rpc.ts";
import type { Where } from "./rpc.ts";
import { openOpencodeCall, resolveOpencodeSession } from "./session.ts";
import type { GetSession, OpencodeBinder } from "./session.ts";
import { colorOf } from "./theme.ts";
import { Viewer } from "./viewer.tsx";

/** The terminal part of the OpenCode plugin: `/binder` and the binder status in the prompt's footer. */

const PANEL = "pi-binder";
/** How often the footer looks for changes. */
const FOOTER_MS = 1500;

const plugin: Plugin.Definition = {
  id: "pi-binder",
  setup(context) {
    const env = newToolEnv();
    const get: GetSession = (sessionID) => context.client.session.get({ sessionID });
    const rootOf = async (sessionID: string): Promise<OpencodeBinder | undefined> => {
      const session = await get(sessionID);
      return session && resolveOpencodeSession(session, get);
    };

    /** Why the viewer can't work here. The binders are files on the machine of the server. */
    const problem = async (): Promise<string | undefined> => {
      try {
        const server = (await context.client.rpc(BinderRpc).where({})) as Where;
        return viewerProblem(server, whereHere(env.config()));
      } catch (error) {
        return `The OpenCode server did not answer for pi-binder: ${error instanceof Error ? error.message : String(error)}`;
      }
    };

    const open = async (): Promise<void> => {
      const why = await problem();
      if (why) return context.ui.toast.show({ title: "pi-binder", message: why, variant: "warning" });
      const { warning } = env.config();
      if (warning) context.ui.toast.show({ title: "pi-binder", message: warning, variant: "warning" });
      if (!context.ui.panel.open(PANEL)) context.ui.toast.show({ title: "pi-binder", message: "Open a session first: the binder belongs to a session.", variant: "info" });
    };

    // OpenCode's `keybinds` setting takes only its own commands, and the options of a plugin reach only its server part.
    const bind = env.config().config.opencodeShortcut;
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "pi-binder.open",
          title: "Open the binder",
          description: "Plan, findings, decisions and checks of this session",
          group: "Session",
          bind,
          palette: true,
          slash: { name: "binder" },
          run: open,
        },
      ],
    }));

    context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === PANEL && panel.sessionID} keyed>
          {(sessionID: string) => (
            <Viewer
              context={context}
              panel={panel}
              env={env}
              // The user edits the plan of the root session, also from a subagent's view.
              openCall={async () => openOpencodeCall(env, get, (await rootOf(sessionID))?.rootId ?? sessionID)}
            />
          )}
        </Show>
      ),
    });

    context.ui.slot({
      append: "prompt.footer.status",
      render: (footer) => {
        const [slots, setSlots] = createSignal<ReturnType<typeof statusSlots>>([]);
        let root: string | undefined;
        const refresh = (): void => {
          const { config } = env.config();
          const events = root !== undefined && config.footerStatus ? readEvents(binderDir(config.storageDir, root)) : [];
          if (events.length === 0) return void setSlots([]);
          const facts = factsOf(deriveCached(events));
          // Steps, open findings, failed checks and the PR, as in Pi's footer.
          const next = statusSlots(facts).slice(1, 4).filter((s) => s.text !== "");
          if (facts.prNumber !== undefined) next.push({ text: `#${facts.prNumber}`, color: "accent" });
          if (next.map((s) => s.text).join() !== slots().map((s) => s.text).join()) setSlots(next);
        };
        createEffect(
          on(
            () => footer.sessionID,
            async (sessionID) => {
              root = undefined;
              refresh();
              const found = sessionID === undefined ? undefined : await rootOf(sessionID).catch(() => undefined);
              if (footer.sessionID !== sessionID) return;
              root = found?.rootId;
              refresh();
            },
          ),
        );
        const timer = setInterval(refresh, FOOTER_MS);
        onCleanup(() => clearInterval(timer));
        return (
          <Show when={slots().length > 0}>
            <text flexShrink={0} wrapMode="none">
              <For each={slots()}>{(s, i) => <span style={{ fg: colorOf(context.theme, s.color) }}>{(i() > 0 ? " " : "") + s.text}</span>}</For>
            </text>
          </Show>
        );
      },
    });
  },
};

export default plugin;
