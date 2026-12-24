import { readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import type { Failed, Methods } from "../../gui/api.ts";
import { deriveCached } from "../derive.ts";
import { toDoc } from "../plan-doc.ts";
import { binderDir, readEvents, TRASH_DIR } from "../store.ts";
import type { ToolEnv } from "../tools/context.ts";
import { listBinders, loadBinderContent, matchBinders, stampOf } from "../view/model.ts";
import { savePlanEdit } from "../view/plan-edit.ts";
import { makeClock } from "../view/style.ts";
import { buildList, buildTabs, previewLines, tabCounts } from "./rows.ts";
import { openRootCall } from "./session.ts";
import type { GetSession } from "./session.ts";

export type PanelHandlers = { [M in keyof Methods]: (input: Methods[M]["input"]) => Promise<Methods[M]["output"] | Failed> };

/**
 * The server's side of the desktop panel, which can't read files. Every client of the server can call it, so ids and paths from outside
 * are only looked up, never made into a path: a binder is a folder that is there, an artifact is one that an event of it names, and only
 * the session's own plan can be written.
 */
export function panelHandlers(env: ToolEnv, get: GetSession): PanelHandlers {
  const clock = makeClock();
  const storageDir = (): string => env.config().config.storageDir;

  const folderOf = (rootId: string): string | undefined => {
    let names: string[];
    try {
      names = readdirSync(storageDir());
    } catch {
      return undefined;
    }
    return rootId !== TRASH_DIR && names.includes(rootId) ? binderDir(storageDir(), rootId) : undefined;
  };

  return {
    binder: answer(async ({ sessionID, rootId, stamp }) => {
      if (rootId !== undefined && stamp !== undefined) {
        const dir = folderOf(rootId);
        if (dir && stampOf(dir) === stamp) return { same: true };
      }
      const own = (await openRootCall(env, get, sessionID)).session.rootId;
      const id = rootId ?? own;
      const dir = folderOf(id);
      if (!dir) return { missing: true };
      // Taken before the events are read: what is written meanwhile is found by the next call.
      const now = stampOf(dir);
      const model = loadBinderContent(storageDir(), id);
      if (!model) return { missing: true };
      const { config, warning } = env.config();
      return {
        rootId: id,
        own: id === own,
        title: model.title ?? id,
        stamp: now,
        tab: config.defaultTab,
        counts: tabCounts(model),
        hasPlan: model.hasPlan,
        tabs: buildTabs(model, clock),
        ...(warning ? { warning } : {}),
      };
    }),

    list: answer(async ({ sessionID, query }) => {
      const own = (await openRootCall(env, get, sessionID)).session.rootId;
      return { items: buildList(matchBinders(listBinders(storageDir(), own), query), clock, own) };
    }),

    preview: answer(async ({ rootId, event, index }) => {
      const dir = folderOf(rootId);
      const artifact = dir && readEvents(dir).find((e) => e.id === event)?.artifacts?.[index];
      if (!artifact) throw new Error("The binder has no such artifact.");
      return { lines: isInside(dir, join(dir, artifact.path)) ? previewLines(join(dir, artifact.path)) : ["(file missing)"] };
    }),

    plan: answer(async ({ sessionID }) => {
      const { binder } = await openRootCall(env, get, sessionID);
      const latest = deriveCached(binder.events()).revisions.at(-1);
      if (!latest) throw new Error("No plan to edit.");
      return { text: toDoc(latest.markdown, latest.steps), revision: latest.revision };
    }),

    // The agent hears of the edit at its next step: `messages.ts` finds it in the event log.
    savePlan: answer(async ({ sessionID, text, from }) => savePlanEdit(await openRootCall(env, get, sessionID), { text, from }, () => {})),
  };
}

/** Answers as OpenCode takes them: it refuses `undefined` in an object, and would send a thrown error as an internal one. */
function answer<I, O>(run: (input: I) => Promise<O>): (input: I) => Promise<O | Failed> {
  return async (input) => {
    try {
      return JSON.parse(JSON.stringify(await run(input))) as O;
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  };
}

/** Whether a file is really in the folder: an event may name a path or a link that leads out of it. False when the file is gone. */
function isInside(dir: string, file: string): boolean {
  try {
    return realpathSync(file).startsWith(realpathSync(dir) + sep);
  } catch {
    return false;
  }
}
