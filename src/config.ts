import { statSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/** The tabs of a binder in `/binder`, in order. */
export const TAB_IDS = ["timeline", "plan", "steps", "findings", "records", "artifacts"] as const;
export type TabId = (typeof TAB_IDS)[number];

export interface BinderConfig {
  /** Editor command template with {file} and {line}; undefined = use Pi's editor settings. */
  editor: string | undefined;
  enable: "auto" | "always" | "manual";
  openItemsNudge: boolean;
  /** Shows the binder's steps, open findings, failed checks and PR in Pi's footer. */
  footerStatus: boolean;
  /** Absolute path, `~` expanded. */
  storageDir: string;
  artifacts: "move" | "copy";
  /** Key that opens /binder, e.g. "ctrl+alt+b"; false = none. Read when Pi loads the extension. */
  shortcut: string | false;
  /** The same in OpenCode, in OpenCode's key syntax. */
  opencodeShortcut: string | false;
  /** The tab a binder opens on in /binder, until the user has been on another one. */
  defaultTab: TabId;
}

export interface LoadedConfig {
  config: BinderConfig;
  /** Set when the file was invalid (defaults or per-key defaults were used). Show once per session. */
  warning?: string;
}

export interface ConfigOptions {
  /** Pi agent dir; default: `getAgentDir()`. */
  agentDir?: string;
  /** Home dir used for `~` expansion; default: os.homedir(). */
  home?: string;
}

export const CONFIG_FILE = "pi-binder.json";

export function expandHome(path: string, home: string = homedir()): string {
  if (path === "~") return home;
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(home, path.slice(2));
  return path;
}

/**
 * Pi's agent dir: `PI_CODING_AGENT_DIR` (Pi sets it for `--agent-dir`), else `~/.pi/agent`. The same as Pi's `getAgentDir`, which
 * OpenCode doesn't have; both hosts read the config there, so they agree on the storage dir.
 */
export function getAgentDir(): string {
  const dir = process.env.PI_CODING_AGENT_DIR;
  return dir ? expandHome(dir) : join(homedir(), ".pi", "agent");
}

function defaults(home: string): BinderConfig {
  return {
    editor: undefined,
    enable: "always",
    openItemsNudge: false,
    footerStatus: true,
    storageDir: join(home, ".pi", "binder"),
    artifacts: "move",
    shortcut: "ctrl+alt+b",
    opencodeShortcut: "<leader>d",
    defaultTab: "timeline",
  };
}

/** Pure validation: turns parsed JSON into a config. Wrong keys fall back to their default and are reported. */
export function parseConfig(raw: unknown, home: string = homedir()): LoadedConfig {
  const config = defaults(home);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { config, warning: `${CONFIG_FILE}: expected a JSON object; using defaults.` };
  }
  const obj = raw as Record<string, unknown>;
  const problems: string[] = [];
  const bad = (key: string, expected: string) => problems.push(`"${key}" must be ${expected}`);

  if (obj.editor !== undefined) {
    if (typeof obj.editor !== "string") bad("editor", "a string");
    else if (obj.editor.trim() !== "") config.editor = obj.editor;
  }
  if (obj.enable !== undefined) {
    if (obj.enable === "auto" || obj.enable === "always" || obj.enable === "manual") config.enable = obj.enable;
    else bad("enable", '"auto", "always" or "manual"');
  }
  if (obj.openItemsNudge !== undefined) {
    if (typeof obj.openItemsNudge === "boolean") config.openItemsNudge = obj.openItemsNudge;
    else bad("openItemsNudge", "true or false");
  }
  if (obj.footerStatus !== undefined) {
    if (typeof obj.footerStatus === "boolean") config.footerStatus = obj.footerStatus;
    else bad("footerStatus", "true or false");
  }
  if (obj.storageDir !== undefined) {
    if (typeof obj.storageDir === "string" && obj.storageDir.trim() !== "") {
      const expanded = expandHome(obj.storageDir.trim(), home);
      if (isAbsolute(expanded)) config.storageDir = expanded;
      else bad("storageDir", "an absolute path or start with ~");
    } else bad("storageDir", "a non-empty string");
  }
  if (obj.artifacts !== undefined) {
    if (obj.artifacts === "move" || obj.artifacts === "copy") config.artifacts = obj.artifacts;
    else bad("artifacts", '"move" or "copy"');
  }
  for (const key of ["shortcut", "opencodeShortcut"] as const) {
    const value = obj[key];
    if (value === undefined) continue;
    if (value === false) config[key] = false;
    else if (typeof value === "string" && value.trim() !== "") config[key] = value.trim();
    else bad(key, 'a key such as "ctrl+alt+b", or false');
  }
  if (obj.defaultTab !== undefined) {
    const tab = TAB_IDS.find((id) => id === obj.defaultTab);
    if (tab) config.defaultTab = tab;
    else bad("defaultTab", `one of ${TAB_IDS.map((id) => `"${id}"`).join(", ")}`);
  }

  return problems.length > 0
    ? { config, warning: `${CONFIG_FILE}: ${problems.join("; ")}; using defaults for these.` }
    : { config };
}

const cache = new Map<string, { mtimeMs: number; size: number; result: LoadedConfig }>();

/** Reads `pi-binder.json` from the Pi agent dir, cached by modification time. A missing file means defaults. */
export function loadConfig(options: ConfigOptions = {}): LoadedConfig {
  const home = options.home ?? homedir();
  const file = join(options.agentDir ?? getAgentDir(), CONFIG_FILE);
  let stat;
  try {
    stat = statSync(file);
  } catch {
    return { config: defaults(home) };
  }
  const key = `${file}\0${home}`;
  const hit = cache.get(key);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.result;

  let result: LoadedConfig;
  try {
    result = parseConfig(JSON.parse(readFileSync(file, "utf8")), home);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    result = { config: defaults(home), warning: `${CONFIG_FILE}: ${detail}; using defaults.` };
  }
  cache.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, result });
  return result;
}

export function quoteShellArg(arg: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return `"${arg.replace(/"/g, '""')}"`;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export interface EditorRequest {
  file: string;
  /** Used only with the configured `editor` template. */
  line?: number;
  /** Pi's `externalEditor` setting (from `pi.getSettings()`), passed in by the caller. */
  piExternalEditor?: string | undefined;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
}

/**
 * Builds the shell command that opens `file` in the editor. Nothing is spawned here: run the result through a shell.
 * Order: config `editor` template, Pi's `externalEditor`, $VISUAL, $EDITOR, then Pi's platform default.
 * Only the config template gets the line number; the others get just the file.
 */
export function resolveEditorCommand(config: Pick<BinderConfig, "editor">, request: EditorRequest): string {
  const { file, line } = request;
  const platform = request.platform ?? process.platform;
  const env = request.env ?? process.env;
  const quoted = quoteShellArg(file, platform);

  if (config.editor) {
    const lineText = String(Math.max(1, Math.trunc(line ?? 1)));
    // Replacer functions keep `$` in paths from being read as replacement patterns.
    const hasFile = config.editor.includes("{file}");
    const filled = config.editor.replace(/\{file\}/g, () => quoted).replace(/\{line\}/g, () => lineText);
    return hasFile ? filled : `${filled} ${quoted}`;
  }

  const piEditor = request.piExternalEditor;
  const fallback =
    (typeof piEditor === "string" && piEditor.trim() !== "" ? piEditor : undefined) ||
    env.VISUAL ||
    env.EDITOR ||
    (platform === "win32" ? "notepad" : "nano");
  return `${fallback} ${quoted}`;
}
