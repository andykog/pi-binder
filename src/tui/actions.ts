import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveEditorCommand } from "../config.ts";
import { derive } from "../derive.ts";
import type { Call } from "../tools/index.ts";
import { defaultRun, clipboardCommands, isWebUrl, openCommand, osc52, revealCommand } from "./system.ts";
import type { Run } from "./system.ts";
import { normalizePlan, storeHumanPlan } from "./plan-edit.ts";
import { authorLabel } from "./style.ts";

/**
 * What `e`, `o`, `r`, `y` and `R` do: run the editor with the TUI stopped, write the temp files that diffs, bodies and
 * other binders' plans open from, edit the plan of the current session's binder, open, reveal and copy files.
 * Results go to the status line through `note`.
 */

/** What the viewer uses of Pi's `TUI` around an editor. */
export interface TuiControl {
  stop(): void;
  start(): void;
  requestRender(force?: boolean): void;
}

/** The outside world, replaceable in tests. */
export interface System {
  run: Run;
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  tmpdir: string;
  /** The user id of the process, where there is one: the temp folders must be its own. */
  uid: number | undefined;
  /** Raw output to the terminal (the clipboard fallback, clearing the screen for an editor). */
  write(text: string): void;
}

export const realSystem = (tmpdir: string): System => ({ run: defaultRun, platform: process.platform, env: process.env, tmpdir, uid: process.getuid?.(), write: (text) => void process.stdout.write(text) });

/** The current Pi session, which the plan edit writes through. Without it nothing can be edited. */
export interface SessionLink {
  /** The session's binder, for writing; undefined for a session without one. */
  call(): Call | undefined;
  /** `pi.sendMessage` with `display: true` and `deliverAs: "nextTurn"`. */
  send(customType: string, content: string): void;
  /** `ctx.ui.confirm`, with the overlay hidden while it is on screen. */
  confirm(title: string, message: string): Promise<boolean>;
  /** Pi's `externalEditor` setting. */
  piEditor(): string | undefined;
}

export interface ActionDeps {
  tui: TuiControl;
  system: System;
  /** The `editor` template of the config, read each time. */
  editor: () => string | undefined;
  session?: SessionLink | undefined;
  /** A line in the status line. */
  note(text: string): void;
}

export const READ_ONLY_NOTE = "Opened a read-only copy: changes you make do not change the binder.";
export const NO_CHANGES_NOTE = "No changes read. If your editor is still open, save, then press `R` to read the file again.";

interface PendingPlan {
  rootId: string;
  file: string;
  /** What the file held when it was written (or last read): the user changed it when it differs. */
  baseline: string;
  /** The revision the file was made from. */
  revision: number;
}

const safeName = (name: string): string => name.replace(/[^\w.-]+/g, "_");

/**
 * The plan files that were written and not read yet, by binder. They outlive the viewer: a GUI editor returns at once, and
 * the user may close `/binder` before pressing `R`, or answer no to the dialog, and come back later.
 */
const pendingPlans = new Map<string, PendingPlan>();

/** For tests: forgets the plan files of earlier viewers. */
export const resetPendingPlans = (): void => pendingPlans.clear();

export class Actions {
  constructor(private readonly deps: ActionDeps) {}

  private get system(): System {
    return this.deps.system;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The editor

  /**
   * The folder for a binder's temp files. `/tmp` is shared on Linux: another user may have made `pi-binder-<uid>` or the binder's
   * folder first (or a symlink), so both must be real folders of ours that nobody else can enter.
   */
  tempDir(rootId: string): string {
    const { platform, uid } = this.system;
    const base = join(this.system.tmpdir, uid === undefined ? "pi-binder" : `pi-binder-${uid}`);
    const dir = join(base, safeName(rootId));
    // One folder at a time, so nothing is created inside a symlink that somebody else put there.
    const privateDir = (path: string): void => {
      mkdirSync(path, { recursive: true, mode: 0o700 });
      const stat = lstatSync(path);
      const unsafe = stat.isSymbolicLink() || !stat.isDirectory() || (platform !== "win32" && ((uid !== undefined && stat.uid !== uid) || (stat.mode & 0o077) !== 0));
      if (unsafe) throw new Error(`${path} is not a private folder of yours: not using it.`);
    };
    privateDir(base);
    privateDir(dir);
    return dir;
  }

  /** Runs the editor on a file, with the TUI stopped meanwhile. Returns a problem text, or undefined when it ran and exited 0. */
  private runEditor(file: string, line?: number): string | undefined {
    const command = resolveEditorCommand({ editor: this.deps.editor() }, {
      file,
      ...(line !== undefined ? { line } : {}),
      piExternalEditor: this.deps.session?.piEditor(),
      env: this.system.env,
      platform: this.system.platform,
    });
    const tui = this.deps.tui;
    let result;
    tui.stop();
    try {
      this.system.write("\x1b[2J\x1b[H");
      result = this.system.run(command, [], { shell: true, inherit: true });
    } finally {
      tui.start();
      tui.requestRender(true);
    }
    if (result.error) return `Could not start the editor: ${result.error}`;
    if (result.status !== 0) return `The editor exited with ${result.status === null ? "an error" : `code ${result.status}`}.`;
    return undefined;
  }

  /** `e` on a file: the file at a line. A missing file is an error line. */
  editFile(path: string, line?: number): void {
    if (!existsSync(path)) return this.deps.note(`File not found: ${path}`);
    const problem = this.runEditor(path, line);
    if (problem) this.deps.note(problem);
  }

  /** `e` on text that is not a file of its own (a body, a diff, another binder's plan): a read-only temp file. */
  editText(rootId: string, name: string, text: string): void {
    let file = safeName(name);
    try {
      file = join(this.tempDir(rootId), file);
      // Written again each time; read-only, so an editor warns that changes are not meant to stay.
      rmSync(file, { force: true });
      writeFileSync(file, text.endsWith("\n") ? text : `${text}\n`, { mode: 0o444 });
      chmodSync(file, 0o444);
    } catch (error) {
      return this.deps.note(`Could not write ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const problem = this.runEditor(file);
    this.deps.note(problem ?? READ_ONLY_NOTE);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Editing the plan

  /** Whether `R` has a file to read for this binder. */
  hasPendingPlan(rootId: string): boolean {
    return pendingPlans.has(rootId);
  }

  /**
   * `e` on the Plan or Steps tab: the latest revision as a writable `plan.md` for the current session's binder (read after the
   * editor exits), a read-only copy for any other binder.
   */
  async editPlan(plan: { rootId: string; markdown: string; revision: number }): Promise<void> {
    const call = this.deps.session?.call();
    if (!call || call.session.rootId !== plan.rootId) return this.editText(plan.rootId, `plan-revision-${plan.revision}.md`, plan.markdown);
    let file = "plan.md";
    const earlier = pendingPlans.get(plan.rootId);
    try {
      file = join(this.tempDir(plan.rootId), file);
      // The file of an earlier `e` that the user has changed and nobody has read: it is theirs, and is not overwritten.
      if (!earlier || earlier.file !== file || !this.changedSince(earlier)) {
        const content = plan.markdown.endsWith("\n") || plan.markdown === "" ? plan.markdown : `${plan.markdown}\n`;
        writeFileSync(file, content, { mode: 0o600 });
        pendingPlans.set(plan.rootId, { rootId: plan.rootId, file, baseline: content, revision: plan.revision });
      }
    } catch (error) {
      return this.deps.note(`Could not write ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const problem = this.runEditor(file);
    if (problem) return this.deps.note(`${problem} Press \`R\` to read the file again: ${file}`);
    await this.readPlan(plan.rootId);
  }

  /** Whether the file differs from what it held when it was written or last read (false when it can't be read). */
  private changedSince(pending: PendingPlan): boolean {
    try {
      return normalizePlan(readFileSync(pending.file, "utf8")) !== normalizePlan(pending.baseline);
    } catch {
      return false;
    }
  }

  /** `R`: reads the plan file again (the editor exited at once, or an answer to the dialog was no). */
  async readPlan(rootId: string): Promise<void> {
    const pending = pendingPlans.get(rootId);
    if (!pending) return this.deps.note("No plan file to read: press `e` on the Plan tab first.");
    const { note } = this.deps;
    let text: string;
    try {
      text = readFileSync(pending.file, "utf8");
    } catch (error) {
      return note(`Could not read ${pending.file}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (normalizePlan(text) === normalizePlan(pending.baseline)) return note(NO_CHANGES_NOTE);

    const session = this.deps.session;
    const call = session?.call();
    if (!session || !call || call.session.rootId !== pending.rootId) return note("This session has no binder to write to.");
    const latest = derive(call.binder.events()).revisions.at(-1);
    if (!latest) return note("The binder has no plan.");
    if (normalizePlan(text) === normalizePlan(latest.markdown)) {
      pending.baseline = text;
      pending.revision = latest.revision;
      return note("No changes: the plan already has this text.");
    }
    if (latest.revision !== pending.revision) {
      const next = latest.revision + 1;
      const yes = await session.confirm("Plan changed", `The plan changed while you edited (revision ${latest.revision} by ${authorLabel(latest.event)}). Save yours as revision ${next} anyway?`);
      if (!yes) return note(`Not saved. Your file is kept: press \`R\` to read it again. ${pending.file}`);
    }
    try {
      const stored = storeHumanPlan(call, text, (type, content) => session.send(type, content));
      pending.baseline = text;
      if (!stored) return note("No changes: the plan already has this text.");
      pending.revision = stored.revision;
      note(`Saved as revision ${stored.revision}. The agent is told with your next prompt.`);
    } catch (error) {
      note(error instanceof Error ? error.message : String(error));
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The file manager and the clipboard

  private launch(what: string, command: { command: string; args: string[] }, ignoreStatus = false): void {
    const result = this.system.run(command.command, command.args);
    if (result.error) this.deps.note(`Could not ${what}: ${result.error}`);
    else if (!ignoreStatus && result.status !== 0) this.deps.note(`Could not ${what}: ${command.command} exited with ${result.status === null ? "an error" : `code ${result.status}`}.`);
  }

  /** `o`: the file in the program that the OS opens it with. */
  open(path: string): void {
    if (!existsSync(path)) return this.deps.note(`File not found: ${path}`);
    this.launch("open the file", openCommand(path, this.system.platform));
  }

  /** `Enter` on a link to a web page. */
  openUrl(url: string): void {
    if (!isWebUrl(url)) return this.deps.note("Not a web link");
    this.launch("open the link", openCommand(url, this.system.platform));
  }

  /** `r`: the file in the file manager. */
  reveal(path: string): void {
    if (!existsSync(path)) return this.deps.note(`File not found: ${path}`);
    // `explorer` exits with 1 although it worked.
    this.launch("reveal the file", revealCommand(path, this.system.platform), this.system.platform === "win32");
  }

  /** `y`: the absolute path on the clipboard, by the first clipboard program that works, else an OSC 52 sequence to the terminal. */
  copy(path: string): void {
    for (const { command, args } of clipboardCommands(this.system.platform, this.system.env)) {
      const result = this.system.run(command, args, { input: path });
      if (!result.error && result.status === 0) return this.deps.note(`Copied the path: ${path}`);
    }
    this.system.write(osc52(path));
    this.deps.note(`Copied the path with the terminal: ${path}`);
  }
}
