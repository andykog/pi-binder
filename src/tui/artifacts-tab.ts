import { stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";
import { artifactNode } from "./artifacts.ts";
import type { Node } from "./rows.ts";
import { createEntries } from "./timeline.ts";
import type { TimelineEnv } from "./timeline.ts";
import { authorName, dim } from "../view/style.ts";

/** The owning event on a collapsed row: short, so that the name and the caption keep their room. */
const OWNER_COLUMN = 28;

/**
 * The Artifacts tab: one row per artifact (name, caption, size) and the event it belongs to. No markers: `Enter` shows
 * the preview, and the event is a link inside the open row.
 */
export function buildArtifactsTab(env: TimelineEnv): Node[] {
  const { model, palette: p, clock } = env;
  const ent = createEntries(env);
  const nodes: Node[] = [];
  for (const event of model.events) {
    for (const [i, a] of (event.artifacts ?? []).entries()) {
      const row = artifactNode({ palette: p, dir: model.dir }, event, a, i);
      const owner = stripTerminalSequences(ent.entry(event).title);
      const who = authorName(event, model.rootId);
      nodes.push({
        ...row,
        marker: false,
        facet: { type: "artifact", author: event.author.kind },
        author: dim(p, truncateToWidth(owner, OWNER_COLUMN, "…")),
        meta: dim(p, [clock.time(event.ts), who].filter((x) => x !== undefined).join(" · ")),
        children: [{ key: `${row.key}:event`, kind: "link", icon: dim(p, "→"), title: p.fg("mdLink", owner), link: { type: "event", id: event.id }, linkLabel: "event" }],
      });
    }
  }
  return nodes.length > 0 ? nodes : [{ key: "none", kind: "info", title: dim(p, "No artifacts.") }];
}
