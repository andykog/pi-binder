import { hostname } from "node:os";
import type { LoadedConfig } from "../config.ts";

/**
 * The one call between the two parts of the plugin. The viewer reads the binder files itself, so it must run on the server's machine and
 * look in the same folder.
 */
export const BinderRpc = {
  id: "pi-binder",
  methods: {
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
