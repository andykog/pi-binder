import { configDefaults, defineConfig } from "vitest/config";

// The OpenCode viewer needs OpenTUI, which runs on Bun: `npm run test:opencode`.
export default defineConfig({ test: { exclude: [...configDefaults.exclude, "test/opencode-tui/**"] } });
