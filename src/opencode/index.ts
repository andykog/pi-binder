import type { Plugin } from "@opencode/plugin";
import { newToolEnv } from "../tools/context.ts";
import { StepMessages } from "./messages.ts";
import { panelHandlers } from "./panel.ts";
import type { PanelHandlers } from "./panel.ts";
import { BinderRpc, whereHere } from "./rpc.ts";
import { openOpencodeCall } from "./session.ts";
import type { GetSession } from "./session.ts";
import { opencodeTools, toolRules } from "./tools.ts";

/** The server part of the OpenCode plugin: the binder tools and what the agent is told. The viewer is in `tui.tsx`. */
const plugin: Plugin.Plugin = {
  id: "pi-binder",
  async setup(ctx) {
    const env = newToolEnv();
    const messages = new StepMessages();
    const get: GetSession = (sessionID) => ctx.session.get({ sessionID });

    /** The model of each session's last request. The session itself names one only when the user picked it. */
    const models = new Map<string, string>();

    const tools = opencodeTools(({ sessionID, agent, messageID }) => openOpencodeCall(env, get, sessionID, { agent, messageID, model: models.get(sessionID) }));
    await ctx.tool.transform((editor) => {
      for (const tool of tools) editor.add(tool);
    });

    await ctx.session.hook("context", (event) => {
      models.set(event.sessionID, `${event.model.providerID}/${event.model.id}`);
      const text = toolRules((name) => Object.hasOwn(event.tools, name));
      if (text) event.system.push({ type: "text", text });
    });

    await ctx.session.hook("compaction", (event) => messages.compacting(event.sessionID));
    await ctx.session.hook("experimental.step", async (event) => {
      try {
        event.messages.push(...messages.next(await openOpencodeCall(env, get, event.sessionID)));
      } catch (error) {
        // A binder that can't be read must not stop the agent.
        console.error("pi-binder:", error);
      }
    });

    // OpenCode checks the input against the schema, which has no types.
    const panel = panelHandlers(env, get) as unknown as Record<keyof PanelHandlers, (input: unknown) => Promise<Record<string, unknown>>>;
    await ctx.rpc.register(BinderRpc, { where: async () => ({ ...whereHere(env.config()) }), ...panel });
  },
};

export default plugin;
