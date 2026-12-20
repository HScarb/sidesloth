import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vitest/config";
import { WxtVitest } from "wxt/testing/vitest-plugin";

export default defineConfig({
  // WxtVitest does not load the WXT config's Vite plugins, so the Solid JSX
  // transform for component tests is added here.
  plugins: [WxtVitest(), solid()],
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    // A DOM environment, not "node": under "node" the Solid plugin compiles
    // and resolves for the server, where onSettled never runs and nothing is
    // reactive (solid-build.test.ts guards this).
    environment: "happy-dom",
  },
});
