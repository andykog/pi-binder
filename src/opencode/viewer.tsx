import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context, PanelInput } from "@opencode/plugin/tui/context";
import type { InputRenderable, Renderable, ScrollBoxRenderable } from "@opentui/core";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { TAB_IDS } from "../config.ts";
import type { TabId } from "../config.ts";
import { toDoc } from "../plan-doc.ts";
import { binderDir } from "../store.ts";
import type { Call, ToolEnv } from "../tools/context.ts";
import { Actions, realSystem } from "../view/actions.ts";
import type { System } from "../view/actions.ts";
import { listBinders, loadBinderContent, matchBinders } from "../view/model.ts";
import type { BinderContent, BinderSummary } from "../view/model.ts";
import { makeClock } from "../view/style.ts";
import { buildList, buildTabs, isOpenable, printed, Rows, search } from "./rows.ts";
import type { Item, Row, Span, Target } from "./rows.ts";
import { colorOf, markdownStyle } from "./theme.ts";

/** The `/binder` viewer in OpenCode's session panel. What it shows is made in `rows.ts`; here it is drawn, and the keys work. */

export interface ViewerProps {
  context: Pick<Context, "theme" | "renderer" | "keymap"> & { ui: { dialog: Pick<Context["ui"]["dialog"], "confirm"> } };
  panel: Pick<PanelInput, "width" | "focus" | "close" | "toggleFullscreen">;
  env: ToolEnv;
  /** Opens the binder of the session for a plan edit; its root is the binder that the viewer opens. */
  openCall: () => Promise<Call>;
  /** For tests. */
  system?: Partial<System>;
  timeZone?: string;
  watchMs?: number;
}

const TITLES: Record<TabId, string> = { timeline: "Timeline", plan: "Plan", steps: "Steps", findings: "Findings", records: "Records", artifacts: "Artifacts" };

/** Lines that one key press scrolls through a text that is taller than the view. */
const SCROLL_STEP = 3;
/** A panel narrower than this shows a count on the current tab only. */
const NARROW = 66;

/** Changes when a binder's events do. */
function stampOf(dir: string): string {
  try {
    const stat = statSync(join(dir, "events.jsonl"));
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "";
  }
}

type View = { type: "binder"; model: BinderContent } | { type: "list"; list: BinderSummary[] };

export function Viewer(props: ViewerProps) {
  const clock = makeClock(props.timeZone);
  const { env } = props;
  const storageDir = (): string => env.config().config.storageDir;

  const [view, setView] = createSignal<View>({ type: "list", list: [] });
  const [tab, setTab] = createSignal<TabId>("timeline");
  const [query, setQuery] = createSignal("");
  const [searching, setSearching] = createSignal(false);
  const [note, setNote] = createSignal("");
  const [current, setCurrent] = createSignal<{ call?: Call; problem?: string }>({});
  // The selected row and the opened items of each place (a tab of a binder, or the list), so that a place is as you left it.
  const [selection, setSelection] = createSignal<ReadonlyMap<string, string>>(new Map());
  const [toggles, setToggles] = createSignal<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  /** The binder on show before the list: `Esc` goes back to it. */
  let before: string | undefined;

  const currentRootId = (): string | undefined => current().call?.session.rootId;
  const place = createMemo(() => {
    const v = view();
    return v.type === "list" ? "list" : `${v.model.rootId}:${tab()}`;
  });

  // -- Rows

  const tabs = createMemo(() => {
    const v = view();
    return v.type === "binder" ? buildTabs(v.model, clock) : undefined;
  });
  const items = createMemo((): Item[] => {
    const v = view();
    if (v.type === "list") return buildList(query().trim() === "" ? v.list : matchBinders(v.list, query()), clock, currentRootId());
    return search(tabs()![tab()], query());
  });
  const layout = new Rows();
  const rows = createMemo(() => layout.layout(items(), toggles().get(place()) ?? new Set()));
  const selectable = createMemo(() => rows().filter((r) => r.item.kind !== "heading"));
  const selected = createMemo((): Row | undefined => {
    const list = selectable();
    const key = selection().get(place());
    // The Timeline starts at its newest entry.
    return list.find((r) => r.key === key) ?? (view().type === "binder" && tab() === "timeline" && query() === "" ? list.at(-1) : list[0]);
  });
  const select = (key: string): void => void setSelection((m) => new Map(m).set(place(), key));
  const toggle = (key: string): void =>
    void setToggles((m) => {
      const keys = new Set(m.get(place()));
      if (!keys.delete(key)) keys.add(key);
      return new Map(m).set(place(), keys);
    });

  // -- Scrolling

  let box: ScrollBoxRenderable | undefined;
  /** The title line of each row, and the row with its open content. */
  const titleOf = new Map<string, Renderable>();
  const blockOf = new Map<string, Renderable>();
  const reveal = (key: string, whole = false): void => {
    box?.afterLayout(() => {
      const block = blockOf.get(key);
      const title = titleOf.get(key);
      if (whole && block) box?.scrollChildIntoView(block);
      // The title last: it must be on screen, also when the block is taller than the view.
      if (title) box?.scrollChildIntoView(title);
    });
  };
  createEffect(on([place, () => selected()?.key], ([, key]) => key !== undefined && reveal(key)));

  /** To the next row (1) or the one before (-1). When text lies between, it scrolls through that first. */
  const move = (delta: 1 | -1): void => {
    const list = selectable();
    const next = list[list.indexOf(selected()!) + delta];
    const node = next && titleOf.get(next.key);
    if (!box) return;
    const top = box.viewport.y;
    const bottom = top + box.viewport.height;
    const away = node ? (delta > 0 ? node.y - bottom : top - 1 - node.y) : SCROLL_STEP;
    if (away >= SCROLL_STEP) box.scrollBy(delta * SCROLL_STEP);
    else if (next) select(next.key);
  };
  /** By pages: the selection goes to the row nearest to where the page ends. */
  const page = (share: number): void => {
    if (!box) return;
    const lines = Math.round(box.viewport.height * share);
    const list = selectable();
    const from = titleOf.get(selected()?.key ?? "")?.y ?? box.viewport.y;
    const wanted = list.filter((r) => {
      const y = titleOf.get(r.key)?.y ?? from;
      return share > 0 ? y > from && y <= from + lines : y < from && y >= from + lines;
    });
    const target = share > 0 ? wanted.at(-1) : wanted[0];
    if (target) select(target.key);
    else box.scrollBy(lines);
  };

  // -- Places

  const show = (next: View): void => {
    setNote("");
    setQuery("");
    setSearching(false);
    setView(next);
  };
  const showTab = (id: TabId): void => {
    const v = view();
    if (v.type !== "binder") return;
    setNote("");
    setQuery("");
    env.lastTabs.set(v.model.rootId, id);
    setTab(id);
  };
  /** Of the events on show, taken before they are read: what is written meanwhile is found by the next `refresh`. */
  let lastStamp = "";
  const showBinder = (rootId: string): boolean => {
    const stamp = stampOf(binderDir(storageDir(), rootId));
    const model = loadBinderContent(storageDir(), rootId);
    if (!model) {
      setNote("That binder was not found.");
      return false;
    }
    lastStamp = stamp;
    setTab(env.lastTabs.get(rootId) ?? env.config().config.defaultTab);
    show({ type: "binder", model });
    return true;
  };
  const showList = (): void => {
    const v = view();
    before = v.type === "binder" ? v.model.rootId : undefined;
    show({ type: "list", list: listBinders(storageDir(), currentRootId()) });
  };

  /** Reads the files again when they changed. The selection stays at the end of the Timeline when it is there. */
  const refresh = (): void => {
    const v = view();
    if (v.type === "list") {
      const list = listBinders(storageDir(), currentRootId());
      if (list.length !== v.list.length || list.some((b, i) => b !== v.list[i])) setView({ type: "list", list });
      return;
    }
    const stamp = stampOf(v.model.dir);
    if (stamp === lastStamp) return;
    const model = loadBinderContent(storageDir(), v.model.rootId);
    if (!model) return;
    lastStamp = stamp;
    const last = selectable().at(-1);
    if (tab() === "timeline" && query() === "" && last && selected() === last) {
      setSelection((m) => {
        const next = new Map(m);
        next.delete(place());
        return next;
      });
    }
    setView({ type: "binder", model });
  };
  const timer = setInterval(refresh, props.watchMs ?? 1000);
  onCleanup(() => clearInterval(timer));

  const open = async (): Promise<void> => {
    let call: Call | undefined;
    try {
      call = await props.openCall();
      setCurrent({ call });
    } catch (error) {
      setCurrent({ problem: error instanceof Error ? error.message : String(error) });
    }
    if (call?.binder.exists() && showBinder(call.session.rootId)) return;
    showList();
    setNote(current().problem ?? "This session has no binder yet.");
  };
  onMount(() => void open());

  // -- Links and files

  const follow = (target: Target): void => {
    const v = view();
    if (target.type === "binder") return void showBinder(target.rootId);
    if (target.type === "url") return actions.openUrl(target.url);
    if (target.type === "file") return void inTerminal(() => actions.editFile(target.path, target.line));
    if (v.type !== "binder") return;
    const item = target.type === "event" ? v.model.d.byId.get(target.id) : undefined;
    const to: TabId = target.type === "step" ? "steps" : item?.kind === "finding" ? "findings" : item?.kind === "record" ? "records" : "timeline";
    const ref = target.type === "step" ? `step:${target.index}` : `event:${item?.id ?? target.id}`;
    const found = tabs()![to].find((i) => i.ref === ref);
    if (!found) return void setNote("That item was not found.");
    showTab(to);
    select(found.key);
    if (!rows().find((r) => r.key === found.key)?.open) toggle(found.key);
    reveal(found.key, true);
  };

  /** `Enter`: follows a link, opens a binder, else opens or closes the row. */
  const activate = (row: Row): void => {
    if (row.item.target) follow(row.item.target);
    else if (row.openable) {
      toggle(row.key);
      reveal(row.key, true);
    }
  };

  /** While a program has the terminal, OpenCode doesn't draw. A dialog needs the terminal back first. */
  let release: (() => Promise<void>) | undefined;
  let busy = false;
  const inTerminal = async (job: () => void | Promise<void>): Promise<void> => {
    if (busy) return;
    busy = true;
    const { renderer } = props.context;
    try {
      await renderer.suspend();
      release = async () => {
        release = undefined;
        await renderer.resume();
      };
      await job();
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      await release?.();
      busy = false;
    }
  };
  const actions = new Actions({
    // `inTerminal` does this: OpenCode's renderer stops and starts asynchronously.
    tui: { stop: () => {}, start: () => {}, requestRender: () => {} },
    system: { ...realSystem(tmpdir()), ...props.system },
    editor: () => env.config().config.editor,
    session: {
      call: () => {
        const { call, problem } = current();
        if (!call) throw new Error(problem ?? "the session is still loading");
        return call;
      },
      // The server finds the edit in the event log and tells the agent (`messages.ts`).
      send: () => {},
      confirm: async (title, message) => {
        await release?.();
        return (await props.context.ui.dialog.confirm({ title, message })) === true;
      },
      piEditor: () => undefined,
    },
    note: setNote,
    told: "The agent is told at its next step.",
  });

  const edit = (): void => {
    const v = view();
    if (v.type !== "binder") return;
    const { model } = v;
    const row = selected();
    if (tab() === "plan" || (tab() === "steps" && !row?.item.file)) {
      const latest = model.d.revisions.at(-1);
      if (!latest) return void setNote("No plan to edit.");
      return void inTerminal(() => actions.editPlan({ rootId: model.rootId, text: toDoc(latest.markdown, latest.steps), revision: latest.revision })).then(refresh);
    }
    if (row?.item.file) return void inTerminal(() => actions.editFile(row.item.file!.path, row.item.file!.line));
    if (row?.item.body) void inTerminal(() => actions.editText(model.rootId, `${row.key.replace(/^.*:/, "")}.md`, row.item.body!));
  };

  const back = (): void => {
    if (query() !== "") return void setQuery("");
    if (view().type === "list" && before !== undefined && showBinder(before)) return;
    props.panel.close();
  };

  // -- Keys

  const isBinder = (): boolean => view().type === "binder";
  const cycleTab = (delta: number): void => showTab(TAB_IDS[(TAB_IDS.indexOf(tab()) + delta + TAB_IDS.length) % TAB_IDS.length]!);
  props.context.keymap.layer(() => ({
    enabled: () => !searching(),
    commands: [
      { bind: "down,j", title: "Next row", run: () => move(1) },
      { bind: "up,k", title: "Previous row", run: () => move(-1) },
      { bind: "pagedown,ctrl+f", title: "Page down", run: () => page(1) },
      { bind: "pageup,ctrl+b", title: "Page up", run: () => page(-1) },
      { bind: "ctrl+d", title: "Half a page down", run: () => page(0.5) },
      { bind: "ctrl+u", title: "Half a page up", run: () => page(-0.5) },
      { bind: "g,home", title: "First row", run: () => void (selectable()[0] && select(selectable()[0]!.key), box?.scrollTo(0)) },
      { bind: "shift+g,end", title: "Last row", run: () => void (selectable().at(-1) && select(selectable().at(-1)!.key)) },
      { bind: "return,space", title: "Open or close", run: () => void (selected() && activate(selected()!)) },
      { bind: "tab", title: "Next tab", run: () => cycleTab(1) },
      { bind: "shift+tab", title: "Previous tab", run: () => cycleTab(-1) },
      ...TAB_IDS.map((id, i) => ({ bind: String(i + 1), title: TITLES[id], run: () => showTab(id) })),
      { bind: "/", title: "Search", run: () => void setSearching(true) },
      { bind: "l", title: "Binder list", run: () => void (isBinder() && showList()) },
      { bind: "f", title: "Full screen", run: () => props.panel.toggleFullscreen() },
      { bind: "e", title: "Edit", run: edit },
      { bind: "shift+r", title: "Read the plan file again", run: () => void (isBinder() && actions.readPlan((view() as { model: BinderContent }).model.rootId).then(refresh)) },
      { bind: "o", title: "Open the file", run: () => void (selected()?.item.file && actions.open(selected()!.item.file!.path)) },
      {
        bind: "y",
        title: "Copy the path or the session id",
        run: () => {
          const row = selected();
          if (row?.item.file) actions.copy(row.item.file.path);
          else if (row?.item.target?.type === "binder") actions.copy(row.item.target.rootId, "the session id");
        },
      },
      { bind: "escape,q", title: "Back or close", run: back },
    ],
  }));
  const endSearch = (keep: boolean): void => {
    if (!keep) setQuery("");
    setSearching(false);
    props.panel.focus();
  };
  props.context.keymap.layer(() => ({
    enabled: searching,
    commands: [
      { bind: "escape", title: "Clear the search", run: () => endSearch(false) },
      { bind: "return", title: "Keep the search", run: () => endSearch(true) },
    ],
  }));

  const hints = createMemo((): string => {
    if (searching()) return "enter keep · esc clear";
    const row = selected();
    const list = !isBinder();
    const plan = tab() === "plan" || tab() === "steps";
    return [
      row?.item.target ? "enter go" : row && isOpenable(row.item) ? (row.open ? "enter close" : "enter open") : undefined,
      !list && plan ? "e edit plan" : row?.item.file ? "e edit · o open · y copy" : undefined,
      list ? "y copy id" : "l binders",
      "/ search",
      "f full",
      query() !== "" ? "esc clear" : list && before !== undefined ? "esc back" : "esc close",
    ]
      .filter((h) => h !== undefined)
      .join(" · ");
  });

  // -- Drawing

  const theme = () => props.context.theme;
  const color = (name: Span["color"]) => colorOf(theme(), name);
  const syntax = createMemo(() => {
    const { renderer } = props.context;
    const style = markdownStyle(theme(), renderer.nativeScene);
    onCleanup(() => void renderer.idle().then(() => style.destroy()));
    return style;
  });
  const count = (id: TabId): string => {
    const v = view();
    if (v.type !== "binder") return "";
    const { model } = v;
    const n = { timeline: 0, plan: 0, steps: 0, findings: model.openFindings, records: model.records, artifacts: model.artifactCount }[id];
    return id === "steps" && model.stepsTotal > 0 ? ` ${model.stepsDone}/${model.stepsTotal}` : n > 0 ? ` ${n}` : "";
  };
  const Spans = (p: { spans: readonly Span[] }) => (
    <For each={p.spans}>{(s) => <span style={{ fg: color(s.color), bold: s.bold ?? false }}>{printed(s.text)}</span>}</For>
  );

  const RowView = (p: { row: Row }) => {
    const { row } = p;
    const { item } = row;
    const isSelected = createMemo(() => selected()?.key === row.key);
    const indent = 2 + row.depth * 2;
    // A binder in the list opens as a whole, so it has no place for a marker.
    const isListed = item.kind === "entry" && item.target !== undefined;
    onCleanup(() => {
      // A new row with the same key may be there already.
      if (titleOf.get(row.key) === title) titleOf.delete(row.key);
      if (blockOf.get(row.key) === block) blockOf.delete(row.key);
    });
    let title!: Renderable;
    let block!: Renderable;
    return (
      <box ref={(r) => blockOf.set(row.key, (block = r))} flexDirection="column" flexShrink={0}>
        <box
          ref={(r) => titleOf.set(row.key, (title = r))}
          flexDirection="row"
          flexShrink={0}
          backgroundColor={isSelected() ? theme().background.raised.high : undefined}
          onMouseDown={() => {
            if (item.kind === "heading") return;
            if (isSelected()) activate(row);
            else select(row.key);
          }}
        >
          <text flexShrink={0} width={indent + (item.kind === "heading" || isListed ? 0 : 2)} fg={color("accent")}>
            {(isSelected() ? "▌" : " ") + " ".repeat(row.depth * 2)}
            <span style={{ fg: color("dim") }}>{row.openable ? ` ${row.open ? "▾" : "▸"} ` : ""}</span>
          </text>
          <text flexGrow={1} flexShrink={1} wrapMode={row.open ? "word" : "none"} truncate={!row.open}>
            <Spans spans={item.title} />
          </text>
          <Show when={item.right}>
            <text flexShrink={0} wrapMode="none">
              {"  "}
              <Spans spans={item.right!} />{" "}
            </text>
          </Show>
        </box>
        <Show when={row.open}>
          <box flexDirection="column" flexShrink={0} paddingLeft={indent + 2} paddingRight={1}>
            <Show when={item.meta}>
              <text fg={color("dim")}>{printed(item.meta!)}</text>
            </Show>
            <Show when={item.body}>
              <markdown content={printed(item.body!)} syntaxStyle={syntax()} fg={color(undefined)} conceal />
            </Show>
            <Show when={item.lines}>
              <text fg={color("muted")} wrapMode="none">
                {item.lines!().join("\n")}
              </text>
            </Show>
          </box>
        </Show>
      </box>
    );
  };

  const heading = (): string => {
    const v = view();
    return v.type === "list" ? "binders" : printed(v.model.title ?? v.model.rootId);
  };

  return (
    <box flexDirection="column" flexGrow={1} width="100%">
      <text flexShrink={0} wrapMode="none" truncate>
        <span style={{ fg: color("dim") }}> pi-binder · </span>
        <span style={{ fg: color(undefined), bold: true }}>{heading()}</span>
      </text>
      <Show when={isBinder()}>
        <box flexDirection="row" flexShrink={0} gap={2} paddingLeft={1}>
          <For each={TAB_IDS}>
            {(id) => (
              <text flexShrink={0} wrapMode="none" onMouseDown={() => showTab(id)} fg={tab() === id ? color("accent") : color("muted")}>
                <span style={{ bold: tab() === id }}>{TITLES[id]}</span>
                {props.panel.width >= NARROW || tab() === id ? count(id) : ""}
              </text>
            )}
          </For>
        </box>
      </Show>
      <Show when={searching() || query() !== ""}>
        <box flexDirection="row" flexShrink={0} paddingLeft={1}>
          <text flexShrink={0} fg={color("muted")}>
            {"Search: "}
          </text>
          <Show when={searching()} fallback={<text>{query()}</text>}>
            <input ref={(r: InputRenderable) => queueMicrotask(() => r.focus())} flexGrow={1} value={query()} onInput={(value: string) => setQuery(value)} />
          </Show>
        </box>
      </Show>
      <scrollbox ref={box} flexGrow={1} marginTop={1}>
        <For each={rows()}>{(row) => <RowView row={row} />}</For>
      </scrollbox>
      <text flexShrink={0} wrapMode="word" fg={color("warning")}>
        {note()}
      </text>
      <text flexShrink={0} wrapMode="word" fg={color("dim")}>
        {hints()}
      </text>
    </box>
  );
}
