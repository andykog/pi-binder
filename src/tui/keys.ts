import { decodeKittyPrintable } from "@earendil-works/pi-tui";

/** The character a key press types, or undefined (also for Ctrl/Alt chords and pastes). */
export function printable(data: string): string | undefined {
  const kitty = decodeKittyPrintable(data);
  if (kitty !== undefined) return kitty;
  const chars = [...data];
  if (chars.length !== 1) return undefined;
  const code = data.codePointAt(0)!;
  return code >= 32 && code !== 127 ? data : undefined;
}
