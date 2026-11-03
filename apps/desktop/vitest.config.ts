// Component tests (`src/**/*.test.tsx`) run under Vitest with happy-dom; pure `.ts` models stay on
// `node --test` (docs/engineering/hud-react-migration.md D5).
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Same alias as the esbuild bundle, so components see the browser build of every dependency.
    alias: {
      "@earendil-works/pi-ai": fileURLToPath(new URL("./src/piAiBrowserShim.ts", import.meta.url)),
    },
  },
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.tsx"],
  },
});
