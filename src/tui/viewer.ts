import { tmpdir } from "node:os";
import type { Component, KeybindingsManager, MarkdownTheme, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { TabId } from "../config.ts";
import { Actions, realSystem } from "../view/actions.ts";
import type { SessionLink, System, TuiControl } from "../view/actions.ts";
import { BinderScreen } from "./binder-screen.ts";
import { ListScreen } from "./list-screen.ts";
import { markdownRenderer } from "./markdown.ts";
import { loadBinderModel } from "../view/model.ts";
import type { Back, Hint, Screen, ScreenDeps } from "./screen.ts";
import { dim, makeClock } from "../view/style.ts";
import type { Palette } from "../view/style.ts";

export interface ViewerDeps {
  /** What the viewer needs of Pi's `TUI`: the terminal height, a render request, and stop and start around an editor. */
  tui: TuiControl & { terminal: { rows: number } };
  palette: Palette;
  keybindings: Pick<KeybindingsManager, "matches">;
  markdownTheme: MarkdownTheme;
  /** Read each time, so a changed config applies. */
  storageDir: () => string;
  /** The last tab on show of each binder, by root session id. It outlives the viewer: the next `/binder` opens on it. */
  lastTabs: Map<string, TabId>;
  /** The tab of a binder not opened before: the `defaultTab` of the config, read each time. */
  defaultTab: () => TabId;
  /** The current session's binder: listed first, and what `/binder` opens. */
  currentRootId?: string | undefined;
  /** For tests; default: the local time zone. */
  timeZone?: string | undefined;
  /** The `editor` template of the config, read each time. */
  editor?: (() => string | undefined) | undefined;
  /** The current Pi session: what the plan edit writes through. Without it the plan is read-only. */
  session?: SessionLink | undefined;
  /** For tests: the programs and the platform. */
  system?: Partial<System> | undefined;
  /** How often to look for changes in `events.jsonl` while open, in milliseconds; 0: never. Default 1000. */
  watchMs?: number | undefined;
}

export type Start =
  | { view: "binder"; rootId: string }
  | { view: "list"; notice?: string | undefined; query?: string | undefined };

/** Rows of the frame that are not the body: top border, bar, separator, status line, footer, bottom border. */
const CHROME = 6;
/** The overlay is about 90% of the terminal height. */
const HEIGHT_SHARE = 0.9;
/** How many places `←` back remembers. */
const MAX_HISTORY = 50;
/** One phase of the blink of the `← back` hint. */
const BLINK_MS = 160;

/**
 * The overlay: a frame with a title, a bar (tabs or search box), the body of the current screen, a status line and a
 * footer with the keys that work on the selected row. It takes keys first (so `ctrl+d` scrolls and does not exit Pi).
 */
export class BinderViewer implements Component {
  private screen: Screen;
  /** The binder you came from: `Esc` in the list returns to it. */
  private binder: BinderScreen | undefined;
  /** Every binder screen opened so far, so that `Esc` after a jump finds the one you came from as you left it. */
  private readonly binders = new Map<string, BinderScreen>();
  /** Where `←` goes back to after following links, and where `→` goes forward to after going back. */
  private readonly backStack: Back[] = [];
  private readonly forwardStack: Back[] = [];
  /** The `← back` hint blinks when it appears: the phases left (odd: highlighted). */
  private blinkPhases = 0;
  private blinkTimer: ReturnType<typeof setInterval> | undefined;
  private status = "";
  private readonly screenDeps: ScreenDeps;
  private readonly jobs = new Set<Promise<void>>();
  private timer: ReturnType<typeof setInterval> | undefined;
  /** The lines of the body in the last render: where a click lands. */
  private bodyHeight = 0;

  constructor(
    private readonly deps: ViewerDeps,
    private readonly done: () => void,
    start: Start,
  ) {
    this.screenDeps = {
      palette: deps.palette,
      keybindings: deps.keybindings,
      markdown: markdownRenderer(deps.markdownTheme),
      clock: makeClock(deps.timeZone),
      storageDir: deps.storageDir,
      lastTabs: deps.lastTabs,
      defaultTab: deps.defaultTab,
      requestRender: () => deps.tui.requestRender(),
      actions: new Actions({
        tui: deps.tui,
        system: { ...realSystem(tmpdir()), ...deps.system },
        editor: () => deps.editor?.(),
        session: deps.session,
        note: (text) => (this.status = text),
      }),
      nav: {
        close: () => this.close(),
        openList: () => this.showList({}),
        openBinder: (rootId) => this.showBinder(rootId),
        back: () => (this.binder ? (this.screen = this.binder) : this.close()),
        note: (text) => (this.status = text),
        track: (job) => this.track(job),
        jumpBinder: (rootId, event) => this.jumpBinder(rootId, event),
        pushBack: (origin) => this.pushBack(origin),
        goBack: () => this.move(this.backStack, this.forwardStack),
        goForward: () => this.move(this.forwardStack, this.backStack),
        canGoBack: () => this.backStack.length > 0,
        canGoForward: () => this.forwardStack.length > 0,
      },
    };
    this.screen = start.view === "binder" ? (this.openBinder(start.rootId) ?? this.newList({ notice: "That binder was not found." })) : this.newList(start);

    const every = deps.watchMs ?? 1000;
    if (every > 0) {
      this.timer = setInterval(() => this.poll(), every);
      this.timer.unref?.();
    }
  }

  private close(): void {
    this.dispose();
    this.done();
  }

  /** Stops watching the files. Pi calls it when the overlay closes. */
  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.stopBlink();
  }

  /** Looks for changes in the files of the screen on show, and draws again when there are some. */
  poll(): boolean {
    const changed = this.screen.refresh();
    if (changed) this.deps.tui.requestRender();
    return changed;
  }

  private track(job: Promise<unknown>): void {
    const run: Promise<void> = job
      .catch((error: unknown) => void (this.status = error instanceof Error ? error.message : String(error)))
      .then(() => {
        this.screen.refresh();
        this.deps.tui.requestRender();
      })
      .finally(() => void this.jobs.delete(run));
    this.jobs.add(run);
  }

  /** Resolves when the jobs that keys started (a plan edit waiting for a dialog) have ended. For tests. */
  async settled(): Promise<void> {
    while (this.jobs.size > 0) await Promise.all([...this.jobs]);
  }

  /** The screen on show, for tests. */
  get current(): "list" | "binder" {
    return this.screen === this.binder ? "binder" : "list";
  }

  private openBinder(rootId: string): BinderScreen | undefined {
    if (this.binder?.rootId === rootId) return this.binder;
    const model = loadBinderModel(this.deps.storageDir(), rootId);
    if (!model) return undefined;
    const screen = new BinderScreen(this.screenDeps, model);
    this.binders.set(rootId, screen);
    return (this.binder = screen);
  }

  private jumpBinder(rootId: string, event: string | undefined): boolean {
    const known = this.binders.get(rootId);
    const screen = known ?? this.openBinder(rootId);
    if (!screen) {
      this.status = "That binder was not found.";
      return false;
    }
    screen.refresh();
    this.binder = screen;
    this.screen = screen;
    screen.arrive(event);
    return true;
  }

  private clearHistory(): void {
    this.backStack.length = 0;
    this.forwardStack.length = 0;
    this.stopBlink();
  }

  private pushBack(origin: Back): void {
    const appears = this.backStack.length === 0;
    this.backStack.push(origin);
    if (this.backStack.length > MAX_HISTORY) this.backStack.shift();
    this.forwardStack.length = 0;
    if (appears) this.startBlink();
  }

  /** `←` or `→`: the last place of `from`; the place on show goes onto `to`. */
  private move(from: Back[], to: Back[]): boolean {
    const place = from.pop();
    if (!place) return false;
    const screen = this.binders.get(place.rootId);
    if (!screen) return false;
    const backAppears = to === this.backStack && to.length === 0;
    if (this.binder) to.push(this.binder.place());
    screen.refresh();
    this.binder = screen;
    this.screen = screen;
    screen.restore(place);
    if (backAppears) this.startBlink();
    return true;
  }

  /** Three blinks: the hint is highlighted, then not, every `BLINK_MS`. */
  private startBlink(): void {
    this.stopBlink();
    this.blinkPhases = 6;
    this.blinkTimer = setInterval(() => {
      this.blinkPhases--;
      if (this.blinkPhases <= 0) this.stopBlink();
      this.deps.tui.requestRender();
    }, BLINK_MS);
    this.blinkTimer.unref?.();
  }

  private stopBlink(): void {
    if (this.blinkTimer) clearInterval(this.blinkTimer);
    this.blinkTimer = undefined;
    this.blinkPhases = 0;
  }

  /** Whether the `← back` hint is highlighted now, for tests. */
  get blinking(): boolean {
    return this.blinkPhases % 2 === 0 && this.blinkPhases > 0;
  }

  private newList(options: { notice?: string | undefined; query?: string | undefined }): ListScreen {
    const session = this.deps.session;
    return new ListScreen(this.screenDeps, {
      ...options,
      currentRootId: this.deps.currentRootId,
      hasBack: () => this.binder !== undefined,
      confirm: session ? (title, message) => session.confirm(title, message) : undefined,
      onRemoved: (rootIds) => this.forget(rootIds),
    });
  }

  /** Binders removed from the list: their screens go, so `Esc`, `←` and `→` don't show them again. */
  private forget(rootIds: string[]): void {
    for (const id of rootIds) this.binders.delete(id);
    if (this.binder && rootIds.includes(this.binder.rootId)) this.binder = undefined;
    // The current session's binder: its next write starts a new one, so no session has seen a revision of it.
    if (this.deps.currentRootId !== undefined && rootIds.includes(this.deps.currentRootId)) {
      try {
        this.deps.session?.call().env.seen.clear();
      } catch {
        // No session: nothing was seen.
      }
    }
  }

  private showList(options: { notice?: string; query?: string }): void {
    this.clearHistory();
    this.screen = this.newList(options);
  }

  private showBinder(rootId: string): void {
    this.clearHistory();
    const binder = this.openBinder(rootId);
    if (binder) this.screen = binder;
    else this.status = "That binder was not found.";
  }

  invalidate(): void {
    this.screenDeps.markdown = markdownRenderer(this.deps.markdownTheme);
    this.screen.invalidate();
  }

  handleInput(data: string): void {
    this.status = "";
    this.screen.refresh();
    this.screen.handleInput(data);
    this.deps.tui.requestRender();
  }

  /** The key that a click on a footer hint presses. */
  private hintInput(hint: Hint): string | undefined {
    const named: Record<string, string> = { Enter: "\r", Esc: "\x1b", Space: " ", "←": "\x1b[D", "→": "\x1b[C" };
    return named[hint.key] ?? (hint.key.length === 1 ? hint.key : undefined);
  }

  /**
   * Fullscreen mode only (Pi calls it for overlays there): the wheel scrolls the body; a click on a tab, a footer hint or
   * a row does what its key does. Presses and drags stay with Pi's text selection, which sends the click when nothing moved.
   */
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const col = event.x - 1;
    const bodyTop = 3;
    const bodyEnd = bodyTop + this.bodyHeight;
    const inBody = event.y >= bodyTop && event.y < bodyEnd;
    if (event.type === "wheel") {
      if (!inBody) return undefined;
      this.screen.wheel(event.wheelDelta ?? 0);
      this.deps.tui.requestRender();
      return { handled: true };
    }
    if (event.type !== "click" || event.button !== "left") return undefined;
    this.status = "";
    this.screen.refresh();
    if (event.y === 1) this.screen.clickBar(col);
    else if (inBody) this.screen.clickBody(event.y - bodyTop);
    else if (event.y === bodyEnd + 1) {
      let at = 1;
      for (const hint of this.screen.hints()) {
        const end = at + visibleWidth(`${hint.key} ${hint.label}`);
        if (col >= at && col < end) {
          const data = this.hintInput(hint);
          if (data !== undefined) this.handleInput(data);
          break;
        }
        at = end + 3;
      }
    } else return undefined;
    this.deps.tui.requestRender();
    return { handled: true };
  }

  render(width: number): string[] {
    const p = this.deps.palette;
    const inner = Math.max(1, width - 2);
    const total = Math.max(CHROME + 3, Math.floor(this.deps.tui.terminal.rows * HEIGHT_SHARE));
    const border = (text: string) => p.fg("border", text);
    const line = (content: string, right = border("│")) => `${border("│")}${truncateToWidth(content, inner, "", true)}${right}`;

    const title = truncateToWidth(this.screen.title(), Math.max(1, inner - 4), "…");
    const top = `${border("╭─ ")}${p.bold(title)}${border(` ${"─".repeat(Math.max(0, inner - 3 - visibleWidth(title)))}╮`)}`;
    this.bodyHeight = total - CHROME;
    const body = this.screen.render(inner, this.bodyHeight);
    // The scrollbar is a part of the right border, so it takes no width from the content.
    const thumb = this.screen.thumb();
    const right = (y: number) => (thumb && y >= thumb.start && y < thumb.end ? p.fg("text", "┃") : border("│"));
    const footer = this.screen
      .hints()
      .map((h) => (h.flash && this.blinking ? p.bg("customMessageBg", p.bold(`${h.key} ${h.label}`)) : `${h.key} ${dim(p, h.label)}`))
      .join(dim(p, " · "));

    return [
      top,
      line(this.screen.bar(inner)),
      border(`├${"─".repeat(inner)}┤`),
      ...body.map((content, y) => line(content, right(y))),
      line(this.status ? ` ${p.fg("warning", this.status)}` : ""),
      line(` ${footer}`),
      border(`╰${"─".repeat(inner)}╯`),
    ];
  }
}
