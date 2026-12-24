import type { KeybindingsManager } from "@earendil-works/pi-tui";
import type { TabId } from "../config.ts";
import type { Actions } from "../view/actions.ts";
import type { Clock, Palette } from "../view/style.ts";
import type { Thumb } from "./viewport.ts";

/** One footer hint: `Enter` `open`. A click on it presses the key. */
export interface Hint {
  key: string;
  label: string;
  /** Blinks with a colored background when it appears (`← back`). */
  flash?: boolean;
}

/** A place in a binder that `←` back and `→` forward return to. */
export interface Back {
  rootId: string;
  tab: string;
  /** The selected row (on the tabs with rows). */
  key?: string;
  /** On the Plan tab: Plan edits at this revision. */
  planRevision?: number;
}

/** What a screen can ask of the viewer around it. */
export interface Nav {
  /** Closes the overlay. */
  close(): void;
  /** `l`: the binder list, remembering the binder you came from. */
  openList(): void;
  /** Opens the binder of a root session on its last tab. */
  openBinder(rootId: string): void;
  /** `Esc` in the list: the binder you came from, or close. */
  back(): void;
  /** A link to another binder: its Timeline, with the event selected. False (with a note) when it does not exist. */
  jumpBinder(rootId: string, event: string | undefined): boolean;
  /** Remember where a jump came from; `←` returns there, also to another binder. Clears the places ahead. */
  pushBack(origin: Back): void;
  /** `←`: the place before; false when there is none. */
  goBack(): boolean;
  /** `→`: the place that `←` left; false when there is none. */
  goForward(): boolean;
  canGoBack(): boolean;
  canGoForward(): boolean;
  /** A line in the status line, shown until the next key. */
  note(text: string): void;
  /** A job that outlives the key (a dialog, an editor that returns later): the screen refreshes when it ends. */
  track(job: Promise<unknown>): void;
}

/** What screens share. `markdown` is replaced when the theme changes. */
export interface ScreenDeps {
  palette: Palette;
  keybindings: Pick<KeybindingsManager, "matches">;
  markdown: (text: string, width: number) => string[];
  clock: Clock;
  storageDir: () => string;
  /** The last tab on show of each binder, by root session id. */
  lastTabs: Map<string, TabId>;
  /** The tab of a binder that is not in `lastTabs`. */
  defaultTab: () => TabId;
  requestRender: () => void;
  nav: Nav;
  /** The editor, file manager and clipboard. */
  actions: Actions;
}

/** A screen of the overlay: the binder with its tabs, or the binder list. The viewer draws the frame around it. */
export interface Screen {
  /** The text in the top border after `pi-binder · `. */
  title(): string;
  /** The line under the top border: tabs, or the search box. */
  bar(width: number): string;
  /** Exactly `height` lines of `width` columns. */
  render(width: number, height: number): string[];
  /** Where the scrollbar thumb is after `render`; undefined when nothing scrolls. */
  thumb(): Thumb | undefined;
  hints(): Hint[];
  handleInput(data: string): void;
  /** Reads the files again when they changed; true when something did. */
  refresh(): boolean;
  /** The mouse wheel over the body: `delta` lines, negative up. */
  wheel(delta: number): void;
  /** A click in the bar (the tabs), at a column of the bar. */
  clickBar(x: number): void;
  /** A click in the body, at a line of it. */
  clickBody(y: number): void;
  /** The theme changed. */
  invalidate(): void;
}

export function padLines(lines: string[], height: number): string[] {
  return lines.length >= height ? lines.slice(0, height) : [...lines, ...Array.from({ length: height - lines.length }, () => "")];
}
