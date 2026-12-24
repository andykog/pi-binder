import type { BinderAnswer, Failed, Methods, Tab } from "./api.ts";
import { locate, Rows, search } from "./rows.ts";
import type { Item, Row, Target } from "./rows.ts";

/** What the desktop panel shows of one session, and what its buttons do. `init.ts` connects it to the app, `draw.ts` draws it. */

/** What it uses of the app's text field. */
export interface TextField {
  Text(): string;
  SetText(text: string): void;
  Focus(): void;
  SetSelectionUtf16(anchor: number, focus: number): boolean;
}

export interface Host<F extends TextField> {
  call<M extends keyof Methods>(method: M, input: Methods[M]["input"]): Promise<Methods[M]["output"] | Failed>;
  /** Something changed: draw again. */
  changed(): void;
  confirm(question: { title: string; body: string; confirmLabel: string; destructive?: boolean }): Promise<boolean>;
  newField(text: string): F;
}

/** An edit of the plan that is not saved. It stays until it is saved or discarded, whatever else the panel shows meanwhile. */
export interface Draft<F> {
  field: F;
  /** The text that the edit started from. */
  original: string;
  /** The revision of that text. */
  from: number;
  saving: boolean;
  problem?: string;
}

export type Status = "loading" | "ready" | "missing";

const sameText = (a: string, b: string): boolean => a.replace(/\r\n/g, "\n").trimEnd() === b.replace(/\r\n/g, "\n").trimEnd();

export class SessionPanel<F extends TextField = TextField> {
  view: "binder" | "list" = "binder";
  status: Status = "loading";
  /** The last call failed. What was read before stays on screen. */
  problem: string | undefined;
  /** What the last action did. */
  note = "";
  binder: BinderAnswer | undefined;
  list: Item[] = [];
  draft: Draft<F> | undefined;
  /** The start of each opened artifact, by the key of its item. */
  readonly previews = new Map<string, string[]>();
  private readonly unread = new Map<string, "reading" | "failed">();
  /** The row that a link led to: highlighted until the user does something else. */
  marked: string | undefined;
  /** The row to bring on screen. */
  private wanted: string | undefined;
  /** The list has reported rows without the wanted one: once is where it starts, twice is the reader. */
  private missed = false;
  /** Where the reader is in each place: the last row on screen, and whether it is the last of all. */
  private readonly positions = new Map<string, { key: string; end: boolean }>();
  /** The rows of the last `rows()`, and what they were made of. */
  private made: { items: unknown; query: string; place: string; rows: Row[] } | undefined;

  /** The binder on show; undefined for the session's own. */
  private rootId: string | undefined;
  private query = "";
  /** The open tab of each binder, and the opened and closed rows of each place. */
  private readonly tabs = new Map<string, Tab>();
  private readonly toggled = new Map<string, Set<string>>();
  private readonly layouts = new Rows();
  /** Goes up when the panel goes to another place: an answer for the one before is dropped. */
  private turn = 0;
  private loading: { turn: number; done: Promise<void> } | undefined;

  private readonly sessionID: string;
  private readonly host: Host<F>;
  /** The state reads and clears it. */
  readonly searchField: F;

  constructor(sessionID: string, host: Host<F>, searchField: F) {
    this.sessionID = sessionID;
    this.host = host;
    this.searchField = searchField;
  }

  get tab(): Tab {
    return this.binder ? (this.tabs.get(this.binder.rootId) ?? this.binder.tab) : "timeline";
  }

  /** The place on show: a tab of a binder, or the list. */
  get place(): string {
    return this.view === "list" ? "list" : `${this.binder?.rootId ?? ""}:${this.tab}`;
  }

  /** Something else than the session's own binder is on show. */
  get away(): boolean {
    return this.view === "list" || this.rootId !== undefined;
  }

  get canEdit(): boolean {
    return this.view === "binder" && this.binder !== undefined && this.binder.own && this.binder.hasPlan && (this.tab === "plan" || this.tab === "steps");
  }

  /** The draft is on show. */
  get editing(): boolean {
    return this.draft !== undefined && this.canEdit;
  }

  rows(): Row[] {
    const { place, query, made } = this;
    const items = this.view === "list" ? this.list : this.binder?.tabs[this.tab];
    if (!items) return [];
    if (made && made.items === items && made.query === query && made.place === place) return made.rows;
    // The server searches the list.
    const rows = this.layouts.layout(this.view === "list" ? items : search(items, query), this.toggled.get(place) ?? new Set());
    this.made = { items, query, place, rows };
    return rows;
  }

  /** The index of the row that the list should scroll to. */
  get scrollTo(): number | undefined {
    const at = this.wanted === undefined ? -1 : this.rows().findIndex((r) => r.key === this.wanted);
    return at < 0 ? undefined : at;
  }

  /** The list tells which rows are on screen: from `first` to the one before `end`. */
  seen(place: string, first: number, end: number): void {
    if (place !== this.place) return;
    const rows = this.rows();
    const at = this.scrollTo;
    if (at !== undefined && (at < first || at >= end) && !this.missed) {
      this.missed = true;
      return;
    }
    // Done. Else the list would go there again when the row gets another index.
    this.want(undefined);
    const last = rows[Math.min(end, rows.length) - 1];
    if (this.query !== "" || !last) return;
    this.positions.set(place, { key: last.key, end: end >= rows.length });
  }

  private want(key: string | undefined): void {
    this.wanted = key;
    this.missed = false;
  }

  // -- Reading

  /** Reads what is on show again. Nothing is drawn when nothing changed. One read at a time. */
  refresh(): Promise<void> {
    if (this.loading?.turn === this.turn) return this.loading.done;
    const { turn } = this;
    const done = (this.view === "list" ? this.readList(turn) : this.readBinder(turn)).finally(() => {
      if (this.loading?.turn === turn) this.loading = undefined;
    });
    this.loading = { turn, done };
    return done;
  }

  private async readBinder(turn: number): Promise<void> {
    const rootId = this.rootId ?? this.binder?.rootId;
    const answer = await this.host.call("binder", { sessionID: this.sessionID, ...(rootId !== undefined ? { rootId } : {}), ...(this.binder ? { stamp: this.binder.stamp } : {}) });
    if (turn !== this.turn) return;
    const problem = "error" in answer ? answer.error : undefined;
    const before = this.binder;
    if ("missing" in answer) {
      if (this.status === "missing" && this.problem === undefined) return;
      this.status = "missing";
      this.binder = undefined;
    } else if ("tabs" in answer) {
      this.status = "ready";
      this.binder = answer;
      if (answer.own) this.rootId = undefined;
      if (!before) this.enter();
      else if (this.positions.get(this.place)?.end) this.toNewest();
    } else if (problem === this.problem) return;
    this.problem = problem;
    this.host.changed();
    if (!problem) this.loadPreviews();
  }

  private async readList(turn: number): Promise<void> {
    const { query } = this;
    const answer = await this.host.call("list", { sessionID: this.sessionID, query });
    if (turn !== this.turn) return;
    // The user typed on: read the newer query at once.
    if (query !== this.query) return this.readList(turn);
    const problem = "error" in answer ? answer.error : undefined;
    const items = "items" in answer ? answer.items : this.list;
    if (this.status === "ready" && problem === this.problem && JSON.stringify(items) === JSON.stringify(this.list)) return;
    this.problem = problem;
    this.list = items;
    if (this.status === "loading") this.enter();
    if (!problem) this.status = "ready";
    this.host.changed();
  }

  // -- Going places

  private go(view: "binder" | "list", rootId?: string): Promise<void> {
    this.turn++;
    this.view = view;
    this.rootId = rootId;
    this.binder = undefined;
    this.list = [];
    this.status = "loading";
    this.problem = undefined;
    this.note = "";
    this.marked = undefined;
    this.want(undefined);
    this.previews.clear();
    this.unread.clear();
    this.clearSearch();
    this.host.changed();
    return this.refresh();
  }

  showList(): Promise<void> {
    return this.go("list");
  }

  showOwn(): Promise<void> {
    return this.go("binder");
  }

  showBinder(rootId: string): Promise<void> {
    return this.go("binder", rootId);
  }

  showTab(tab: Tab): void {
    if (!this.binder || tab === this.tab) return;
    this.tabs.set(this.binder.rootId, tab);
    this.note = "";
    this.marked = undefined;
    this.clearSearch();
    this.enter();
    this.host.changed();
    this.loadPreviews();
  }

  /** The list is drawn anew: it goes where the reader was in this place, else to its start. */
  enter(): void {
    const position = this.positions.get(this.place);
    this.want(position?.key);
    if (!position || position.end) this.toNewest();
  }

  /** The Timeline starts at its newest entry, and stays there while the reader does. */
  private toNewest(): void {
    if (this.view === "binder" && this.tab === "timeline" && this.query === "") this.want(this.rows().at(-1)?.key);
  }

  /** The text of the search field changed. */
  setQuery(query: string): void {
    if (query === this.query) return;
    this.query = query;
    this.marked = undefined;
    this.want(undefined);
    this.host.changed();
    if (this.view === "list") void this.refresh();
  }

  private clearSearch(): void {
    this.query = "";
    if (this.searchField.Text() !== "") this.searchField.SetText("");
  }

  toggle(key: string): void {
    const keys = this.toggled.get(this.place) ?? new Set();
    if (!keys.delete(key)) keys.add(key);
    this.toggled.set(this.place, keys);
    this.made = undefined;
    this.marked = undefined;
    this.host.changed();
    this.loadPreviews();
  }

  /** Goes to the item that a link leads to, opens it and highlights it. */
  follow(target: Target): void {
    if (target.type === "binder") return void this.showBinder(target.rootId);
    const found = this.binder && locate(this.binder.tabs, target);
    if (!found) return this.say("That item was not found.");
    this.showTab(found.tab);
    this.clearSearch();
    if (!this.rows().find((r) => r.key === found.key)?.open) this.toggle(found.key);
    this.want(found.key);
    this.marked = found.key;
    this.host.changed();
  }

  /** Reads the start of the opened artifacts that are not read yet. One that failed is tried again. */
  private loadPreviews(): void {
    for (const { key, open, item } of this.rows()) {
      if (!open || !item.artifact || this.unread.get(key) === "reading" || (this.previews.has(key) && !this.unread.has(key))) continue;
      this.unread.set(key, "reading");
      void this.readPreview(key, item.artifact);
    }
  }

  private async readPreview(key: string, artifact: { event: string; index: number }): Promise<void> {
    const rootId = this.binder!.rootId;
    const answer = await this.host.call("preview", { rootId, ...artifact });
    if (rootId !== this.binder?.rootId) return;
    if ("error" in answer) this.unread.set(key, "failed");
    else this.unread.delete(key);
    this.previews.set(key, "error" in answer ? [answer.error] : answer.lines);
    this.host.changed();
  }

  say(note: string): void {
    this.note = note;
    this.host.changed();
  }

  // -- Editing the plan

  /** Opens the plan document in the text field. */
  async edit(): Promise<void> {
    if (this.draft) return;
    const answer = await this.host.call("plan", { sessionID: this.sessionID });
    if (this.draft) return;
    if ("error" in answer) return this.say(answer.error);
    const field = this.host.newField(answer.text);
    // At the top, not at the end where a new text leaves the caret.
    field.SetSelectionUtf16(0, 0);
    this.draft = { field, original: answer.text, from: answer.revision, saving: false };
    this.say("");
    field.Focus();
  }

  async save(): Promise<void> {
    const { draft } = this;
    if (!draft || draft.saving) return;
    const text = draft.field.Text();
    if (sameText(text, draft.original)) return this.close("No changes.");
    draft.saving = true;
    delete draft.problem;
    this.host.changed();
    const problem = await this.send(draft, text, draft.from).catch((error: unknown) => `Not saved: ${error instanceof Error ? error.message : String(error)}`);
    draft.saving = false;
    if (problem !== undefined) draft.problem = problem;
    this.host.changed();
  }

  /** Returns why it was not saved. */
  private async send(draft: Draft<F>, text: string, from: number): Promise<string | undefined> {
    const answer = await this.host.call("savePlan", { sessionID: this.sessionID, text, from });
    if (!("status" in answer)) return `Not saved: ${answer.error}`;
    switch (answer.status) {
      case "invalid": {
        const line = /^line (\d+):/.exec(answer.error)?.[1];
        if (line) selectLine(draft.field, Number(line));
        return `Not saved: ${answer.error}.`;
      }
      case "conflict":
        // Another revision may come in while the question is on screen: then it asks again.
        if (await this.host.confirm({ title: "Plan changed", body: answer.question, confirmLabel: "Replace" })) return this.send(draft, text, answer.revision);
        return "Not saved: the plan changed while you edited. Your draft is kept.";
      case "saved":
        this.close(`${answer.note} The agent is told at its next step.`);
        break;
      case "unchanged":
        this.close("No changes: the plan already has this text.");
    }
    // A read that started before the save has the old plan.
    this.turn++;
    await this.refresh();
    return undefined;
  }

  async cancel(): Promise<void> {
    const { draft } = this;
    if (!draft || draft.saving) return;
    const changed = !sameText(draft.field.Text(), draft.original);
    if (changed && !(await this.host.confirm({ title: "Discard your edit?", body: "Your changes to the plan are not saved.", confirmLabel: "Discard", destructive: true }))) return;
    // It may have been saved while the question was on screen.
    if (this.draft === draft && !draft.saving) this.close("");
  }

  private close(note: string): void {
    if (this.editing) this.enter();
    this.draft = undefined;
    this.say(note);
  }
}

function selectLine(field: TextField, line: number): void {
  const lines = field.Text().split("\n");
  const start = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
  field.SetSelectionUtf16(start, start + (lines[line - 1]?.length ?? 0));
  field.Focus();
}
