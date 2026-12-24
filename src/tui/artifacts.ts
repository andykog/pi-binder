import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { getCapabilities, hyperlink, Image, replaceControlCharacters } from "@earendil-works/pi-tui";
import type { BinderEvent, StoredArtifact } from "../store.ts";
import type { Node, Preview } from "./rows.ts";
import { dim, formatSize, oneLine } from "../view/style.ts";
import type { Palette } from "../view/style.ts";

/** Artifact rows (Timeline, Artifacts tab) and their previews: an inline image, or the first lines of a text file. */

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
/** A preview reads at most this much of a file. */
const TEXT_BYTES = 64 * 1024;
const IMAGE_BYTES = 10 * 1024 * 1024;
const TEXT_LINES = 200;
/** The most an inline image takes of the screen, in cells: with the size and path lines it fits the 12-line body limit. */
const IMAGE_CELLS = { width: 60, height: 10 };
/** Files remembered per cache: an image keeps its file as base64 (up to 10 MB) for the life of Pi. */
const CACHED_FILES = 6;

/** The name of a stored artifact: the file name without the `<sha256-12>-` prefix. */
export const artifactName = (a: Pick<StoredArtifact, "path">): string => basename(a.path).replace(/^[0-9a-f]{12}-/, "");

export const imageType = (a: Pick<StoredArtifact, "path">): string | undefined => IMAGE_TYPES[extname(a.path).toLowerCase()];

/** `❏` for one artifact, `❏ 2` for more: the dim marker on a collapsed row that has artifacts. */
export const artifactTrail = (p: Palette, count: number): string | undefined => (count === 0 ? undefined : dim(p, count === 1 ? "❏" : `❏ ${count}`));

/** The text as an OSC 8 link to the file, in terminals that have them. */
export const fileLink = (text: string, file: string): string => (getCapabilities().hyperlinks ? hyperlink(text, pathToFileURL(file).href) : text);

interface Cached<T> {
  stamp: string;
  value: T;
}
const images = new Map<string, Cached<Image | undefined>>();
const texts = new Map<string, Cached<string[] | "binary">>();

function stampOf(file: string): string | undefined {
  try {
    const stat = statSync(file);
    return stat.isFile() ? `${stat.mtimeMs}:${stat.size}` : undefined;
  } catch {
    return undefined;
  }
}

function remember<T>(cache: Map<string, Cached<T>>, file: string, stamp: string, make: () => T): T {
  const hit = cache.get(file);
  if (hit && hit.stamp === stamp) return hit.value;
  const value = make();
  if (cache.size >= CACHED_FILES) cache.delete(cache.keys().next().value!);
  cache.set(file, { stamp, value });
  return value;
}

function readHead(file: string): Buffer {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(TEXT_BYTES);
    return buffer.subarray(0, readSync(fd, buffer, 0, TEXT_BYTES, 0));
  } finally {
    closeSync(fd);
  }
}

/** The preview for a width: size, path (a link), and the image or the first lines of the file. */
export function previewLines(p: Palette, file: string, shownPath: string, artifact: StoredArtifact, width: number): Preview {
  const head = [dim(p, formatSize(artifact.size)), dim(p, fileLink(shownPath, file))];
  const lines = (...more: string[]): Preview => ({ lines: [...head, ...more] });
  const stamp = stampOf(file);
  if (stamp === undefined) return lines(dim(p, "(file missing)"));
  const type = imageType(artifact);
  if (type) {
    const image = remember(images, file, stamp, () => {
      if (artifact.size > IMAGE_BYTES) return undefined;
      try {
        return new Image(readFileSync(file).toString("base64"), type, { fallbackColor: (text) => dim(p, text) }, { maxWidthCells: IMAGE_CELLS.width, maxHeightCells: IMAGE_CELLS.height, filename: basename(file) });
      } catch {
        return undefined;
      }
    });
    if (!image) return lines(dim(p, "(image too large to preview)"));
    const rows = image.render(width);
    // A single line (a one-row image, or the text fallback) is never cut in two.
    return { ...lines(...rows), ...(rows.length > 1 ? { image: { start: head.length, end: head.length + rows.length } } : {}) };
  }
  const text = remember(texts, file, stamp, (): string[] | "binary" => {
    try {
      const head = readHead(file);
      if (head.includes(0)) return "binary";
      const all = head.toString("utf8").split(/\r?\n/);
      if (all.at(-1) === "") all.pop();
      return all.slice(0, TEXT_LINES).map((line) => replaceControlCharacters(line.replaceAll("\t", "  ")));
    } catch {
      return [];
    }
  });
  return text === "binary" ? lines(dim(p, "(binary file)")) : lines(...text);
}

export interface ArtifactEnv {
  palette: Palette;
  /** The binder folder: stored paths are relative to it. */
  dir: string;
}

/** The row of one artifact of an event. It always has something to show: size, path and preview. */
export function artifactNode(env: ArtifactEnv, event: BinderEvent, a: StoredArtifact, index: number): Node {
  const p = env.palette;
  const file = join(env.dir, a.path);
  return {
    key: `${event.id}:a${index}`,
    kind: "artifact",
    icon: p.fg("muted", "❏"),
    title: fileLink(artifactName(a), file) + (a.caption ? dim(p, ` · ${oneLine(a.caption)}`) : ""),
    badge: dim(p, formatSize(a.size)),
    openable: true,
    openLabel: imageType(a) ? "preview" : "first lines",
    file: { path: file, image: imageType(a) !== undefined },
    ...(imageType(a) ? {} : { edit: { path: file } }),
    body: { render: (width) => previewLines(p, file, a.path, a, width) },
  };
}
