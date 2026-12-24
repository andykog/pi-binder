import type { RecordType } from "../derive.ts";
import type { GroupedRows, Node } from "./rows.ts";
import { dim } from "../view/style.ts";
import { createEntries } from "./timeline.ts";
import type { TimelineEnv } from "./timeline.ts";

/** The Records tab: requirements, decisions, deviations, notes and PRs, each type under its heading. */

const HEADINGS: Record<RecordType, string> = { requirement: "Requirements", decision: "Decisions", deviation: "Deviations", note: "Notes", pr: "PRs" };

/** `group`'s `keep` is the filter (active records by default): a heading shows only above records that pass. */
export function buildRecords(env: TimelineEnv): GroupedRows {
  const { model, palette: p } = env;
  const ent = createEntries(env);
  const rows = model.d.records.map((record) => ({ type: record.type, node: ent.tabEntry(record.event) }));
  return {
    group: (keep = () => true) => {
      if (rows.length === 0) return [{ key: "none", kind: "info", title: dim(p, "No records.") }];
      const nodes: Node[] = [];
      for (const [type, heading] of Object.entries(HEADINGS)) {
        const shown = rows.filter((row) => row.type === type && keep(row.node)).map((row) => row.node);
        if (shown.length === 0) continue;
        if (nodes.length > 0) nodes.push({ key: `gap:${type}`, kind: "info", title: "" });
        nodes.push({ key: `head:${type}`, kind: "info", title: p.bold(heading) }, ...shown);
      }
      return nodes;
    },
  };
}
