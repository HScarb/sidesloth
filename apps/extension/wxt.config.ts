import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

export default defineConfig({
  // The bench's fault build goes elsewhere so it can never be mistaken for the production one.
  outDir: process.env.WXT_BENCH_FAULTS ? ".output-faults" : ".output",
  zip: { artifactTemplate: "sidesloth-{{version}}.zip" },
  imports: false,
  vite: () => ({ plugins: [solid(), tailwindcss()], build: { target: "chrome116" } }),
  manifest: {
    name: "__MSG_app_name__",
    description: "__MSG_app_description__",
    default_locale: "en",
    minimum_chrome_version: "116",
    action: {},
    permissions: [
      "sidePanel",
      "storage",
      "scripting",
      "activeTab",
      "tabs",
      "contextMenus",
      "favicon",
      "webRequest",
    ],
    host_permissions: ["<all_urls>"],
  },
});
