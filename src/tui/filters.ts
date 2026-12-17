import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { Body, Facet, Node } from "./rows.ts";

/**
 * Filters of a row tab: type, author kind and state, and a text search. They apply to the top-level rows (an open
 * item's content goes with it); a group matches when any row in it does.
 */
export interface Filter {
  /** Words that must all be in the row (case-insensitive); empty: no search. */
  query: string;
  type?: string | undefined;
  author?: string | undefined;
  /** A state, or `NEEDS_ACTION` for open and blocked (the default of the Findings tab). */
  state?: string | undefined;
}

export const NO_FILTER: Filter = { query: "" };

/** The state filter that shows open and blocked items. */
export const NEEDS_ACTION = "action";

export const isFiltered = (f: Filter): boolean => f.query.trim() !== "" || f.type !== undefined || f.author !== undefined || f.state !== undefined;

export const sameFilter = (a: Filter, b: Filter): boolean => a.query === b.query && a.type === b.type && a.author === b.author && a.state === b.state;

const stateText = (state: string): string => (state === NEEDS_ACTION ? "open + blocked" : state.replace("_", " "));

/** `type check · author human · state open + blocked · search "foo"`. */
export function describeFilter(f: Filter): string {
  return [
    f.type !== undefined ? `type ${f.type}` : undefined,
    f.author !== undefined ? `author ${f.author}` : undefined,
    f.state !== undefined ? `state ${stateText(f.state)}` : undefined,
    f.query.trim() !== "" ? `search "${f.query.trim()}"` : undefined,
  ]
    .filter((x) => x !== undefined)
    .join(" · ");
}

export { stateText };

const asList = (facet: Node["facet"]): Facet[] => (facet === undefined ? [] : Array.isArray(facet) ? facet : [facet]);

function facetOk(facet: Node["facet"], f: Filter): boolean {
  if (f.type === undefined && f.author === undefined && f.state === undefined) return true;
  const stateOk = (state: string | undefined): boolean => (f.state === undefined ? true : f.state === NEEDS_ACTION ? state === "open" || state === "blocked" : state === f.state);
  return asList(facet).some((x) => (f.type === undefined || x.type === f.type) && (f.author === undefined || x.author === f.author) && stateOk(x.state));
}

const bodyText = (body: Body | undefined): string => (body === undefined ? "" : "markdown" in body ? body.markdown : "lines" in body ? body.lines.join("\n") : "");

/** The text of a node and everything in it, lowercase, without styling: what a search looks in. */
const texts = new WeakMap<Node, string>();
export function searchText(node: Node): string {
  let text = texts.get(node);
  if (text === undefined) {
    const own = [node.title, node.openTitle, node.author, node.badge, node.trail, node.meta, bodyText(node.body)].filter((x): x is string => !!x);
    const inner = [...(node.children ?? []), ...(node.attached ?? [])].map(searchText);
    text = [stripTerminalSequences(own.join("\n")).toLowerCase(), ...inner].join("\n");
    texts.set(node, text);
  }
  return text;
}

/** Whether a row passes the filter: its facts and every word of the search. */
export function matchesFilter(node: Node, f: Filter): boolean {
  if (!facetOk(node.facet, f)) return false;
  const terms = f.query.toLowerCase().split(/\s+/).filter((t) => t !== "");
  if (terms.length === 0) return true;
  const text = searchText(node);
  return terms.every((t) => text.includes(t));
}

/** The rows that pass the filter; day separators stay only above rows that stay. Information rows go while a filter is on. */
export function applyFilter(nodes: readonly Node[], f: Filter): Node[] {
  if (!isFiltered(f)) return [...nodes];
  const out: Node[] = [];
  let day: Node | undefined;
  for (const node of nodes) {
    if (node.kind === "day") {
      day = node;
      continue;
    }
    if (node.kind === "info") continue;
    if (!matchesFilter(node, f)) continue;
    if (day) out.push(day);
    day = undefined;
    out.push(node);
  }
  return out;
}

/** Rows that count in "N of M": not the separators and information rows. */
export const countRows = (nodes: readonly Node[]): number => nodes.filter((n) => n.kind !== "day" && n.kind !== "info").length;

export interface FacetOptions {
  type: string[];
  author: string[];
  state: string[];
}

const AUTHORS = ["human", "agent", "bot"];
const STATES = ["open", "blocked", "in_progress", "pending", "active", "pass", "fail", "done", "resolved", "cancelled", "replaced"];

/** The values that the rows of a tab have, in a stable order: what `t`, `a` and `s` cycle through. */
export function facetOptions(nodes: readonly Node[]): FacetOptions {
  const types: string[] = [];
  const authors = new Set<string>();
  const states = new Set<string>();
  for (const node of nodes) {
    for (const facet of asList(node.facet)) {
      if (facet.type !== undefined && !types.includes(facet.type)) types.push(facet.type);
      if (facet.author !== undefined) authors.add(facet.author);
      if (facet.state !== undefined) states.add(facet.state);
    }
  }
  const order = (known: string[]) => (a: string, b: string) => (known.indexOf(a) + 1 || 99) - (known.indexOf(b) + 1 || 99);
  return { type: types, author: [...authors].sort(order(AUTHORS)), state: [...states].sort(order(STATES)) };
}

/** The value after `current` in `values` (`undefined` is "any"), wrapping around. A value not in the list gives the first. */
export function cycle<T>(values: readonly T[], current: T): T {
  const at = values.indexOf(current);
  return values[(at + 1) % values.length]!;
}
