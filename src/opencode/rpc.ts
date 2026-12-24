import { hostname } from "node:os";
import type { LoadedConfig } from "../config.ts";

const string = { type: "string" } as const;
const whole = { type: "integer", minimum: 0 } as const;
const input = <P extends Record<string, unknown>>(properties: P, required: readonly (keyof P & string)[]) => ({ type: "object", properties, required, additionalProperties: false }) as const;
/** The answers of `panel.ts` are typed in `gui/api.ts`; the schema doesn't repeat it. */
const output = { type: "object" } as const;

/**
 * The calls to the server part. `where` is for the terminal viewer, which reads the binder files itself, so it must run on the server's
 * machine and look in the same folder. The other methods are for the desktop panel, which can't read files.
 */
export const BinderRpc = {
  id: "pi-binder",
  methods: {
    binder: { input: input({ sessionID: string, rootId: string, stamp: string }, ["sessionID"]), output },
    list: { input: input({ sessionID: string, query: string }, ["sessionID", "query"]), output },
    preview: { input: input({ rootId: string, event: string, index: whole }, ["rootId", "event", "index"]), output },
    plan: { input: input({ sessionID: string }, ["sessionID"]), output },
    savePlan: { input: input({ sessionID: string, text: string, from: whole }, ["sessionID", "text", "from"]), output },
    where: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: { host: { type: "string" }, storageDir: { type: "string" } },
        required: ["host", "storageDir"],
        additionalProperties: false,
      },
    },
  },
  events: {},
} as const;

export interface Where {
  host: string;
  storageDir: string;
}

export const whereHere = (config: LoadedConfig): Where => ({ host: hostname(), storageDir: config.config.storageDir });

/** Why the viewer can't show the server's binders; undefined when it can. */
export function viewerProblem(server: Where, here: Where): string | undefined {
  if (server.host !== here.host) return `The binder viewer works only on the machine of the OpenCode server (${server.host}).`;
  if (server.storageDir !== here.storageDir) return `The OpenCode server keeps its binders in ${server.storageDir}, this terminal looks in ${here.storageDir}.`;
  return undefined;
}
