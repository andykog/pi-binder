import { spawnSync } from "node:child_process";
import { dirname } from "node:path";

/** What the viewer asks of the operating system: run a program, open a file, reveal it, copy text. Pure where it can be. */

export interface RunOptions {
  /** `command` is a shell command line (the editor template). */
  shell?: boolean;
  /** The program shares the terminal (an editor). Otherwise its output is dropped. */
  inherit?: boolean;
  /** Text for its standard input (the clipboard programs). */
  input?: string;
}

export interface RunResult {
  /** The exit code; null when the program did not run or was killed. */
  status: number | null;
  /** Set when the program could not be started. */
  error?: string;
}

/** Runs a program and waits for it. Tests pass a fake. */
export type Run = (command: string, args: string[], options?: RunOptions) => RunResult;

export const defaultRun: Run = (command, args, options = {}) => {
  const stdio = options.inherit ? "inherit" : options.input !== undefined ? (["pipe", "ignore", "ignore"] as const) : "ignore";
  const result = spawnSync(command, args, { stdio: stdio as never, ...(options.shell ? { shell: true } : {}), ...(options.input !== undefined ? { input: options.input } : {}), timeout: options.inherit ? undefined : 5000 });
  return { status: result.status, ...(result.error ? { error: result.error.message } : {}) };
};

/** What `Enter` on a link may hand to the OS: web pages only (not `file:` URLs, which could start a program). */
export const isWebUrl = (url: string): boolean => /^https?:\/\//i.test(url);

export interface Command {
  command: string;
  args: string[];
}

/** The OS opener: `open`, `rundll32 url.dll,FileProtocolHandler`, `xdg-open`. Windows does not go through `cmd`, which would read `&` in a URL or path as a command. */
export function openCommand(file: string, platform: NodeJS.Platform = process.platform): Command {
  if (platform === "darwin") return { command: "open", args: [file] };
  if (platform === "win32") return { command: "rundll32", args: ["url.dll,FileProtocolHandler", file] };
  return { command: "xdg-open", args: [file] };
}

/** Shows the file in the file manager: selected on macOS and Windows, its folder on Linux. */
export function revealCommand(file: string, platform: NodeJS.Platform = process.platform): Command {
  if (platform === "darwin") return { command: "open", args: ["-R", file] };
  if (platform === "win32") return { command: "explorer", args: [`/select,${file}`] };
  return { command: "xdg-open", args: [dirname(file)] };
}

/**
 * Moves a file or folder to the OS trash: Apple's `trash` (macOS 15 and later), `gio trash` (GLib), or the Recycle Bin through
 * PowerShell. In PowerShell the path is a single-quoted string, where a quote (also a typographic one) is written twice.
 */
export function trashCommand(path: string, platform: NodeJS.Platform = process.platform): Command {
  if (platform === "darwin") return { command: "/usr/bin/trash", args: [path] };
  if (platform === "win32") {
    const quoted = `'${path.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
    const script = `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(${quoted}, 'OnlyErrorDialogs', 'SendToRecycleBin')`;
    return { command: "powershell", args: ["-NoProfile", "-NonInteractive", "-Command", script] };
  }
  return { command: "gio", args: ["trash", path] };
}

/** The clipboard programs to try, in order. When none works the text goes out as an OSC 52 sequence (see `osc52`). */
export function clipboardCommands(platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): Command[] {
  if (platform === "darwin") return [{ command: "pbcopy", args: [] }];
  if (platform === "win32") return [{ command: "clip", args: [] }];
  const wayland = { command: "wl-copy", args: [] };
  const x11 = [
    { command: "xclip", args: ["-selection", "clipboard"] },
    { command: "xsel", args: ["--clipboard", "--input"] },
  ];
  return env.WAYLAND_DISPLAY ? [wayland, ...x11] : [...x11, wayland];
}

/** A terminal escape sequence that asks the terminal to put `text` on the clipboard. */
export const osc52 = (text: string): string => `\x1b]52;c;${Buffer.from(text, "utf8").toString("base64")}\x07`;
