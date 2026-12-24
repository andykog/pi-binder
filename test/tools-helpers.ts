import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Mock, vi } from "vitest";
import type { BinderConfig, LoadedConfig } from "../src/config.ts";
import { derive } from "../src/derive.ts";
import { toDoc } from "../src/plan-doc.ts";
import { binderTools } from "../src/pi/tool.ts";
import { createToolEnv } from "../src/tools/index.ts";
import type { PiEnv, ToolHost } from "../src/tools/index.ts";
import type { GitProbe } from "../src/store.ts";
import { readEvents } from "../src/store.ts";
import { makeTempDir, writeChild } from "./helpers.ts";
import { fakeGit, makeChild, makeRoot } from "./store-helpers.ts";
import type { BoundSession } from "./store-helpers.ts";

export interface Rig {
  tmp: string;
  storageDir: string;
  work: string;
  env: PiEnv;
  root: BoundSession;
  active: string[];
  config: { value: LoadedConfig };
  /** A tool-call context for a session (default: the root). */
  host(session?: { sessionId: string; sessionFile: string }): ToolHost & { ui: { notify: Mock<NonNullable<ToolHost["ui"]>["notify"]> } };
  /** Calls a tool, as Pi does. */
  call(name: string, params?: object, host?: ToolHost): Promise<ToolResult>;
  events(): ReturnType<typeof readEvents>;
  state(): ReturnType<typeof derive>;
  /** Writes a file under the work folder and returns its path. */
  file(name: string, content?: string): string;
}

export interface ToolResult {
  content: { type: string; text: string }[];
  details: any;
  structuredContent?: any;
}

export function makeRig(options: { git?: GitProbe; artifacts?: "move" | "copy"; active?: string[] } = {}): Rig {
  const tmp = makeTempDir();
  const storageDir = join(tmp, "binder");
  const work = join(tmp, "work");
  mkdirSync(work, { recursive: true });
  const root = makeRoot(tmp);
  const active = options.active ?? ["read", "bash", "binder_enable"];
  const config: Rig["config"] = {
    value: { config: { editor: undefined, enable: "auto", openItemsNudge: true, footerStatus: true, storageDir, artifacts: options.artifacts ?? "move", shortcut: "ctrl+alt+b", opencodeShortcut: "<leader>d", defaultTab: "timeline" } satisfies BinderConfig },
  };
  const env = createToolEnv(
    {
      getActiveTools: () => [...active],
      setActiveTools: (names) => void active.splice(0, active.length, ...names),
    },
    { config: () => config.value, git: options.git ?? fakeGit() },
  );
  const tools = new Map(binderTools(env).map((t) => [t.name, t]));

  const host: Rig["host"] = (session = root) => ({
    cwd: work,
    model: { provider: "test", id: "model-1" },
    ui: { notify: vi.fn() },
    sessionManager: {
      getSessionId: () => session.sessionId,
      getSessionFile: () => session.sessionFile,
      getSessionDir: () => join(tmp, "sessions", "--proj--"),
      getLeafId: () => "entry-1",
      getSessionName: () => undefined,
    },
  });

  return {
    tmp,
    storageDir,
    work,
    env,
    root,
    active,
    config,
    host,
    async call(name, params = {}, h = host()) {
      const tool = tools.get(name);
      if (!tool) throw new Error(`no tool ${name}`);
      return (await tool.execute("call-1", params as never, undefined, undefined, h as never)) as ToolResult;
    },
    events: () => readEvents(join(storageDir, root.rootId)),
    state: () => derive(readEvents(join(storageDir, root.rootId))),
    file(name, content = "data") {
      const path = join(work, name);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, content);
      return path;
    },
  };
}

export const text = (result: ToolResult): string => result.content.map((c) => c.text).join("\n");

/** A plan document, for `binder_write_plan`. */
export const planDoc = (markdown: string, steps: { n: number; title: string; description?: string }[] = []): string => toDoc(markdown, steps);

/** A child session of the rig's root (same binder). */
export function childOf(rig: Rig, id = "child-session-1"): BoundSession {
  const child = makeChild(rig.root, id);
  // The child's file must exist: Pi has written its header by the time a tool runs.
  const written = writeChild({ id: rig.root.sessionId, file: rig.root.sessionFile }, id);
  return { ...child, sessionFile: written.file };
}
