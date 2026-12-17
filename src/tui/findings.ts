import type { FindingView } from "../derive.ts";
import { titleOf } from "../tools/validate.ts";
import type { Node } from "./rows.ts";
import { needsAction } from "./model.ts";
import { createEntries } from "./timeline.ts";
import type { TimelineEnv } from "./timeline.ts";
import { dim, oneLine } from "./style.ts";
import type { Palette } from "./style.ts";

/** The Findings tab: findings with their update thread and state; comments grouped by thread. */

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);

/** The rows of the findings, built once; `group` arranges the ones that a filter keeps. */
export interface FindingRows {
  group(keep?: (row: Node) => boolean): Node[];
}

/**
 * The findings, with comments grouped by thread. `group`'s `keep` is the filter (open and blocked by default): it picks
 * the findings before they are grouped, so a thread shows only the comments that pass.
 */
export function buildFindings(env: TimelineEnv): FindingRows {
  const { model, palette: p } = env;
  const ent = createEntries(env);
  const all = model.d.findings;
  const node = (f: FindingView): Node => ({ ...ent.tabEntry(f.event, { text: f.latest }), ref: `event:${f.id}` });
  const rows = new Map(all.map((f) => [f, node(f)]));
  return { group: (keep = () => true) => arrange(p, all, rows, keep) };
}

function arrange(p: Palette, all: readonly FindingView[], rows: ReadonlyMap<FindingView, Node>, keep: (row: Node) => boolean): Node[] {
  if (all.length === 0) return [{ key: "none", kind: "info", title: dim(p, "No findings.") }];
  const nodes: Node[] = [];

  const shown = all.filter((f) => keep(rows.get(f)!));
  const threadOf = (f: FindingView): string | undefined => (str(f.event.source) !== undefined ? str(f.event.thread) : undefined);
  const groups = new Map<string, FindingView[]>();
  for (const f of shown) {
    const thread = threadOf(f);
    if (thread !== undefined) groups.set(thread, [...(groups.get(thread) ?? []), f]);
  }

  const placed = new Set<string>();
  for (const f of shown) {
    const thread = threadOf(f);
    const group = thread !== undefined ? groups.get(thread)! : undefined;
    if (!group || group.length < 2) {
      nodes.push(rows.get(f)!);
      continue;
    }
    if (placed.has(thread!)) continue;
    placed.add(thread!);
    const first = group[0]!;
    const open = group.filter(needsAction).length;
    const kids = group.map((f) => rows.get(f)!);
    nodes.push({
      key: `thread:${thread}`,
      kind: "entry",
      icon: p.fg("accent", "✉"),
      title: `Comments: ${oneLine(titleOf(first.latest)) || "(untitled)"}`,
      badge: dim(p, `${group.length} comments${open > 0 ? ` · ${open} open` : ""}`),
      children: kids,
      facet: kids.flatMap((k) => k.facet ?? []),
    });
  }
  return nodes;
}
