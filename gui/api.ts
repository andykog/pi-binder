import type { Item } from "./rows.ts";

/** What the desktop panel asks of the server part (`src/opencode/panel.ts`), and the answers. Every method may answer `Failed` instead. */

export const TABS = ["timeline", "plan", "steps", "findings", "records", "artifacts"] as const;
export type Tab = (typeof TABS)[number];

export interface Failed {
  error: string;
}

export interface BinderAnswer {
  rootId: string;
  /** The open session's own binder: only its plan can be edited. */
  own: boolean;
  title: string;
  /** Send it back to hear only whether something changed. */
  stamp: string;
  /** The tab that a binder opens on first (the `defaultTab` setting). */
  tab: Tab;
  /** `3/5` on Steps, the number of items that count on other tabs. */
  counts: Partial<Record<Tab, string>>;
  hasPlan: boolean;
  tabs: Record<Tab, Item[]>;
  /** What is wrong in `pi-binder.json`. */
  warning?: string;
}

export interface Methods {
  /** A binder; the session's own without `rootId`. `same` when it still has this `stamp`. */
  binder: { input: { sessionID: string; rootId?: string; stamp?: string }; output: BinderAnswer | { same: true } | { missing: true } };
  /** All binders, or the ones that match the query. */
  list: { input: { sessionID: string; query: string }; output: { items: Item[] } };
  /** The first lines of an artifact. */
  preview: { input: { rootId: string; event: string; index: number }; output: { lines: string[] } };
  /** The plan document of the session's own binder. */
  plan: { input: { sessionID: string }; output: { text: string; revision: number } };
  /** Saves it. `from`: the revision that the edit started from, or a newer one that the user agreed to replace. */
  savePlan: {
    input: { sessionID: string; text: string; from: number };
    output: { status: "saved"; revision: number; note: string } | { status: "unchanged"; revision: number } | { status: "invalid"; error: string } | { status: "conflict"; revision: number; question: string };
  };
}
