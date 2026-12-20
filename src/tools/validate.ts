import type { Derived, ItemView } from "../derive.ts";
import { PlanChangedError } from "../plan.ts";
import { BinderError, ID_PREFIX, idKind } from "../store.ts";
import type { ArtifactInput, Author, IdKind } from "../store.ts";

export const isBlank = (text: string | undefined): boolean => text === undefined || text.trim() === "";

/** Drops `undefined` and empty-string fields, so events hold only what the caller gave. */
export function compact<T extends Record<string, unknown>>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== "")) as Partial<T>;
}

/** The first non-empty line of a text, for a default title. */
export function firstLine(text: string | undefined): string | undefined {
  return text?.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== "");
}

/** A title: trimmed, one line. */
export function checkTitle(title: string | undefined, field = "title", hint = " (put more in body)"): string | undefined {
  if (title === undefined || title.trim() === "") return undefined;
  if (/[\r\n]/.test(title.trim())) throw new BinderError(`${field} must be one line${hint}`);
  return title.trim();
}

/** An author given as `kind:name` (`human:alice`, `agent:reviewer`, `bot:ci`), or `human` for the user. */
export function checkAuthor(author: string | undefined): Author | undefined {
  if (author === undefined) return undefined;
  if (typeof author !== "string") throw new BinderError('author must be text: "kind:name", e.g. "agent:reviewer"');
  const at = author.indexOf(":");
  const kind = (at === -1 ? author : author.slice(0, at)).trim();
  const name = at === -1 ? "" : author.slice(at + 1).trim();
  if (kind !== "human" && kind !== "agent" && kind !== "bot") throw new BinderError(`author "${author}": the kind before ":" must be human, agent or bot`);
  if (kind !== "human" && name === "") throw new BinderError(`author "${author}" needs a name, e.g. "${kind}:reviewer": only the user ("human") goes without one`);
  return name === "" ? { kind } : { kind, name };
}

/** The note an action needs, or none. `needing` lists the actions that must have one. */
export function checkNote(note: string | undefined, action: string, needing: readonly string[], hint: string): string | undefined {
  if (isBlank(note)) {
    if (needing.includes(action)) throw new BinderError(`a note is needed to ${action} ${hint}`);
    return undefined;
  }
  return note;
}

export function checkAction<T extends string>(action: string, allowed: readonly T[], what: string): T {
  if (!(allowed as readonly string[]).includes(action)) throw new BinderError(`action for ${what} must be one of: ${allowed.join(", ")}`);
  return action as T;
}

export function checkArtifacts(artifacts: ArtifactInput[] | undefined): ArtifactInput[] | undefined {
  if (artifacts === undefined) return undefined;
  if (!Array.isArray(artifacts)) throw new BinderError("artifacts must be a list of {path, caption?}");
  for (const a of artifacts) {
    if (typeof a?.path !== "string" || a.path.trim() === "") throw new BinderError("artifact: path is required");
  }
  return artifacts.length === 0 ? undefined : artifacts;
}

export function checkList<T>(list: T[] | undefined, field: string): T[] {
  if (!Array.isArray(list) || list.length === 0) throw new BinderError(`${field} is empty: give at least one item`);
  return list;
}

/** Runs `fn` for item `index` of a batch; errors of a batch with several items say which item failed. */
export function forItem<T>(label: string, index: number, count: number, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (count > 1 && error instanceof BinderError && !(error instanceof PlanChangedError)) {
      throw new BinderError(`${label} ${index + 1}: ${error.message}`);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Ids

const WRONG_KIND: Record<IdKind, string> = {
  plan: "a plan revision: use binder_edit_plan",
  finding: "a finding: use binder_update_finding",
  verification: "a verification: use binder_cancel",
  record: "a record: use binder_cancel",
  update: "an update, and updates can't be changed: change the item it is about",
  meta: "a meta event, which the extension writes",
};

const KIND_NAME: Record<IdKind, string> = {
  plan: "a plan revision",
  finding: "a finding",
  verification: "a verification",
  record: "a record (requirement, decision, note, report, deviation or pr)",
  update: "an update",
  meta: "a meta event",
};

/**
 * The item an id names, checked to be of `expected` kind. A wrong-kind id gets an error that names the right tool.
 * `purpose` `"reference"` is for fields that point at an item (`replaces`) instead of changing it.
 */
export function requireItem(d: Derived, id: string, expected: "finding" | "verification" | "record", purpose: "change" | "reference" = "change"): ItemView {
  const kind = typeof id === "string" ? idKind(id) : undefined;
  if (kind === undefined) {
    throw new BinderError(`"${id}" is not a binder id: expected ${KIND_NAME[expected]} (${ID_PREFIX[expected]}…), as given by binder_status or a tool result`);
  }
  if (kind !== expected) {
    throw new BinderError(purpose === "change" ? `${id} is ${WRONG_KIND[kind]}` : `${id} is ${KIND_NAME[kind]}, not ${KIND_NAME[expected]}`);
  }
  const item = d.byId.get(id);
  if (!item || item.kind !== expected) throw new BinderError(`${id} is not in this binder`);
  return item;
}

/** One line for an item or event: its title, else the first line of its body, else its url (a `pr` record needs only that). */
export function titleOf(event: Readonly<Record<string, unknown>>): string {
  const title = typeof event.title === "string" ? event.title.trim() : "";
  if (title !== "") return title;
  const body = typeof event.body === "string" ? (firstLine(event.body) ?? "") : "";
  if (body !== "") return body;
  return typeof event.url === "string" ? event.url.trim() : "";
}
