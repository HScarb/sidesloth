import solid from "vite-plugin-solid";
import { defineConfig } from "vitest/config";
import { WxtVitest } from "wxt/testing/vitest-plugin";

export default defineConfig({
  // WxtVitest does not load WXT modules, so the Solid JSX transform for
  // component tests is added here.
  plugins: [WxtVitest(), solid()],
  // vite-plugin-solid would make jsdom the default; component tests opt into
  // happy-dom per file instead.
  test: { include: ["src/**/*.test.{ts,tsx}"], environment: "node" },
});
