import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

export default defineConfig({
  // The bench's fault build goes elsewhere so it can never be mistaken for the production one.
  outDir: process.env.WXT_BENCH_FAULTS ? ".output-faults" : ".output",
  zip: { artifactTemplate: "sidesloth-{{version}}-{{browser}}.zip" },
  imports: false,
  vite: () => ({ plugins: [solid(), tailwindcss()], build: { target: "chrome116" } }),
  manifest: ({ mode }) => ({
    name: "__MSG_app_name__",
    default_locale: "en",
    minimum_chrome_version: "116",
    action: {},
    permissions: ["sidePanel", "storage", "scripting", "activeTab", "tabs"],
    optional_host_permissions: ["https://*/*", "http://*/*"],
    // WXT isolates this mode in chrome-mv3-e2e. Playwright cannot accept browser prompts.
    ...(mode === "e2e" && { host_permissions: ["http://127.0.0.1/*", "https://fixture.test/*"] }),
  }),
});
