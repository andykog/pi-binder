import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIG_FILE, loadConfig, parseConfig, quoteShellArg, resolveEditorCommand } from "../src/config.ts";
import { makeTempDir } from "./helpers.ts";

let tmp: string;
let agentDir: string;
const home = "/home/test";

beforeEach(() => {
  tmp = makeTempDir();
  agentDir = join(tmp, "agent");
  mkdirSync(agentDir, { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const write = (text: string, mtimeSeconds?: number) => {
  const file = join(agentDir, CONFIG_FILE);
  writeFileSync(file, text);
  if (mtimeSeconds !== undefined) utimesSync(file, mtimeSeconds, mtimeSeconds);
};

describe("loadConfig", () => {
  it("uses defaults, without a warning, when there is no file", () => {
    expect(loadConfig({ agentDir, home })).toEqual({
      config: { editor: undefined, enable: "always", openItemsNudge: false, footerStatus: true, storageDir: "/home/test/.pi/binder", artifacts: "move", shortcut: "ctrl+alt+b", opencodeShortcut: "<leader>d", defaultTab: "timeline" },
    });
  });

  it("reads all keys and expands ~ in storageDir", () => {
    write(JSON.stringify({ editor: "code -g {file}:{line}", enable: "manual", openItemsNudge: true, footerStatus: false, storageDir: "~/binders", artifacts: "copy", shortcut: "ctrl+b", opencodeShortcut: "f6", defaultTab: "plan" }));
    expect(loadConfig({ agentDir, home })).toEqual({
      config: { editor: "code -g {file}:{line}", enable: "manual", openItemsNudge: true, footerStatus: false, storageDir: "/home/test/binders", artifacts: "copy", shortcut: "ctrl+b", opencodeShortcut: "f6", defaultTab: "plan" },
    });
  });

  it("turns the shortcut off with false", () => {
    write(JSON.stringify({ shortcut: false }));
    expect(loadConfig({ agentDir, home }).config.shortcut).toBe(false);
  });

  it("keeps an absolute storageDir as it is", () => {
    write(JSON.stringify({ storageDir: "/data/binder" }));
    expect(loadConfig({ agentDir, home }).config.storageDir).toBe("/data/binder");
  });

  it("rejects a relative storageDir with a warning and uses the default", () => {
    write(JSON.stringify({ storageDir: "binders" }));
    const { config, warning } = loadConfig({ agentDir, home });
    expect(config.storageDir).toBe("/home/test/.pi/binder");
    expect(warning).toContain('"storageDir"');
  });

  it("falls back to defaults with a warning on invalid JSON", () => {
    write("{ nope");
    const { config, warning } = loadConfig({ agentDir, home });
    expect(config.enable).toBe("always");
    expect(config.artifacts).toBe("move");
    expect(warning).toContain(CONFIG_FILE);
    expect(warning).toContain("using defaults");
  });

  it("falls back to defaults with a warning when the JSON is not an object", () => {
    write("[1,2]");
    expect(loadConfig({ agentDir, home })).toMatchObject({ config: { enable: "always" }, warning: expect.stringContaining("JSON object") });
  });

  it("uses the default for a key of the wrong type, keeps the valid keys, and names the keys in the warning", () => {
    write(JSON.stringify({ enable: "sometimes", openItemsNudge: "yes", footerStatus: "no", artifacts: "copy", editor: 5, storageDir: "", shortcut: true, opencodeShortcut: "", defaultTab: "plans" }));
    const { config, warning } = loadConfig({ agentDir, home });
    expect(config).toEqual({ editor: undefined, enable: "always", openItemsNudge: false, footerStatus: true, storageDir: "/home/test/.pi/binder", artifacts: "copy", shortcut: "ctrl+alt+b", opencodeShortcut: "<leader>d", defaultTab: "timeline" });
    for (const key of ["enable", "openItemsNudge", "footerStatus", "editor", "storageDir", "shortcut", "opencodeShortcut", "defaultTab"]) expect(warning).toContain(`"${key}" must be`);
    expect(warning).not.toContain('"artifacts" must be');
  });

  it("ignores unknown keys and an empty editor", () => {
    write(JSON.stringify({ later: 1, editor: "  " }));
    expect(loadConfig({ agentDir, home })).toEqual({ config: expect.objectContaining({ editor: undefined }) });
  });

  it("is cached by modification time and reloads when the file changes", () => {
    write(JSON.stringify({ enable: "auto" }), 1_000_000);
    const first = loadConfig({ agentDir, home });
    expect(first.config.enable).toBe("auto");
    expect(loadConfig({ agentDir, home })).toBe(first);
    write(JSON.stringify({ enable: "manual" }), 1_000_100);
    expect(loadConfig({ agentDir, home }).config.enable).toBe("manual");
  });

  it("goes back to defaults when the file is removed", () => {
    write(JSON.stringify({ enable: "manual" }));
    expect(loadConfig({ agentDir, home }).config.enable).toBe("manual");
    rmSync(join(agentDir, CONFIG_FILE));
    expect(loadConfig({ agentDir, home }).config.enable).toBe("always");
  });

  it("reads the Pi agent dir (PI_CODING_AGENT_DIR) by default", () => {
    write(JSON.stringify({ enable: "manual" }));
    const before = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    try {
      expect(loadConfig({ home }).config.enable).toBe("manual");
    } finally {
      if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = before;
    }
  });
});

describe("parseConfig", () => {
  it("gives defaults for an empty object", () => {
    expect(parseConfig({}, home)).toEqual(loadConfig({ agentDir: join(tmp, "none"), home }));
  });
});

describe("resolveEditorCommand", () => {
  const file = "/work/my proj/it's.ts";
  const q = `'/work/my proj/it'\\''s.ts'`;
  const posix = { platform: "linux" as const, env: {} };

  it("fills {file} (shell-quoted) and {line} in the configured template", () => {
    expect(resolveEditorCommand({ editor: "code -g {file}:{line}" }, { file, line: 42, ...posix })).toBe(`code -g ${q}:42`);
    expect(resolveEditorCommand({ editor: "nvim +{line} {file}" }, { file, line: 7, ...posix })).toBe(`nvim +7 ${q}`);
  });

  it("appends the file when the template has no {file}, and ignores the line without {line}", () => {
    expect(resolveEditorCommand({ editor: "code --wait" }, { file, line: 3, ...posix })).toBe(`code --wait ${q}`);
  });

  it("uses line 1 for {line} when no line is given", () => {
    expect(resolveEditorCommand({ editor: "zed {file}:{line}" }, { file: "/a.ts", ...posix })).toBe("zed '/a.ts':1");
  });

  it("does not treat $ in a path as a replacement pattern", () => {
    expect(resolveEditorCommand({ editor: "ed {file}" }, { file: "/a/$&b", ...posix })).toBe("ed '/a/$&b'");
  });

  it("falls back to Pi's externalEditor, then $VISUAL, then $EDITOR, then the platform default; the line is not passed", () => {
    const base = { file: "/a.ts", line: 9, platform: "linux" as const };
    const env = { VISUAL: "vis", EDITOR: "ed" };
    expect(resolveEditorCommand({ editor: undefined }, { ...base, piExternalEditor: "pi-ed --wait", env })).toBe("pi-ed --wait '/a.ts'");
    expect(resolveEditorCommand({ editor: undefined }, { ...base, piExternalEditor: "  ", env })).toBe("vis '/a.ts'");
    expect(resolveEditorCommand({ editor: undefined }, { ...base, env: { EDITOR: "ed" } })).toBe("ed '/a.ts'");
    expect(resolveEditorCommand({ editor: undefined }, { ...base, env: {} })).toBe("nano '/a.ts'");
    expect(resolveEditorCommand({ editor: undefined }, { ...base, env: {}, platform: "darwin" })).toBe("nano '/a.ts'");
    expect(resolveEditorCommand({ editor: undefined }, { ...base, env: {}, platform: "win32" })).toBe('notepad "/a.ts"');
  });

  it("the configured editor wins over every fallback", () => {
    expect(resolveEditorCommand({ editor: "mine {file}" }, { file: "/a", piExternalEditor: "pi", env: { VISUAL: "v" }, platform: "linux" })).toBe("mine '/a'");
  });
});

describe("quoteShellArg", () => {
  it("quotes for POSIX shells and Windows", () => {
    expect(quoteShellArg("a b", "linux")).toBe("'a b'");
    expect(quoteShellArg("a'b", "linux")).toBe(`'a'\\''b'`);
    expect(quoteShellArg('C:\\a "b"', "win32")).toBe('"C:\\a ""b"""');
  });
});
