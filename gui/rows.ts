/**
 * What a viewer shows, as data, and the rows it makes with some items open. The terminal viewer and the desktop panel both use it.
 *
 * It is here because OpenCode Desktop loads only the files of this folder. For the same reason it imports nothing.
 */

/** The names that both hosts have a color for. */
export type Color = "accent" | "success" | "warning" | "error" | "muted" | "dim" | "mdLink" | "mdHeading";

export interface Span {
  text: string;
  color?: Color | undefined;
  bold?: boolean;
}

/** Where a link goes. */
export type Target =
  | { type: "event"; id: string }
  | { type: "step"; index: number }
  | { type: "file"; path: string; line?: number | undefined }
  | { type: "url"; url: string }
  | { type: "binder"; rootId: string };

/** Plain JSON: the server part sends it to the desktop panel. */
export interface Item {
  /** Unique in its tab. */
  key: string;
  /** What a link to it names: `event:<id>` or `step:<index>`. */
  ref?: string;
  /** A heading can't be selected. */
  kind: "entry" | "link" | "heading";
  title: Span[];
  /** At the right end of the row. */
  right?: Span[];
  /** Shown when the item is open: a dim line of facts, Markdown, plain lines or the start of an artifact, then the items inside. */
  meta?: string;
  body?: string;
  lines?: string[];
  /** An artifact of the binder: which one of which event. Its first lines are read when the item is open. */
  artifact?: { event: string; index: number };
  children?: Item[];
  /** Open until the user closes it. */
  open?: boolean;
  /** Where a link, or a binder in the list, goes. */
  target?: Target;
  /** The file that the file actions work on. */
  file?: { path: string; line?: number | undefined };
}

/** Where a link to an event or a step leads: findings and records to their own tabs, other events to the Timeline. */
export function locate<T extends string>(tabs: Readonly<Record<T, readonly Item[]>>, target: Target): { tab: T; key: string } | undefined {
  const ref = target.type === "event" ? `event:${target.id}` : target.type === "step" ? `step:${target.index}` : undefined;
  if (ref === undefined) return undefined;
  for (const tab of ["steps", "findings", "records", "timeline"] as T[]) {
    const found = tabs[tab]?.find((i) => i.ref === ref);
    if (found) return { tab, key: found.key };
  }
  return undefined;
}

export interface Row {
  key: string;
  item: Item;
  depth: number;
  open: boolean;
  /** Has something to open. */
  openable: boolean;
}

export const isOpenable = (item: Item): boolean =>
  item.kind === "entry" && (item.body !== undefined || item.lines !== undefined || item.artifact !== undefined || item.meta !== undefined || (item.children?.length ?? 0) > 0);

const textOf = (item: Item): string => [...item.title, ...(item.right ?? [])].map((s) => s.text).join("") + `\n${item.body ?? ""}\n${item.meta ?? ""}\n${(item.children ?? []).map(textOf).join("\n")}`;

/** The items whose text, inside included, has all words of the query. A heading stays when an item under it does. */
export function search(items: readonly Item[], query: string): Item[] {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w !== "");
  if (words.length === 0) return [...items];
  const out: Item[] = [];
  let head: Item | undefined;
  for (const item of items) {
    if (item.kind === "heading") {
      head = item;
      continue;
    }
    const text = textOf(item).toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    if (head) out.push(head);
    head = undefined;
    out.push(item);
  }
  return out.length > 0 ? out : [{ key: "none", kind: "heading", title: [{ text: "No matches.", color: "dim" }] }];
}

/**
 * The rows of a list with some items open. A row that did not change is the same object as before, so the screen keeps what it drew.
 */
export class Rows {
  private last = new Map<string, Row>();

  /** `toggled`: the items that the user opened or closed, against how they start. */
  layout(items: readonly Item[], toggled: ReadonlySet<string>): Row[] {
    const rows: Row[] = [];
    const next = new Map<string, Row>();
    const add = (item: Item, depth: number): void => {
      const openable = isOpenable(item);
      const open = openable && (item.open ?? false) !== toggled.has(item.key);
      const before = this.last.get(item.key);
      const row = before && before.item === item && before.open === open && before.depth === depth ? before : { key: item.key, item, depth, open, openable };
      next.set(item.key, row);
      rows.push(row);
      if (open) for (const child of item.children ?? []) add(child, depth + 1);
    };
    for (const item of items) add(item, 0);
    this.last = next;
    return rows;
  }
}
