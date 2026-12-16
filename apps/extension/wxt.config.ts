import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-solid"],
  imports: false,
  vite: () => ({ plugins: [tailwindcss()], build: { target: "chrome116" } }),
  manifest: {
    name: "__MSG_app_name__",
    default_locale: "en",
    minimum_chrome_version: "116",
    action: {},
    permissions: ["sidePanel", "storage", "scripting", "activeTab", "tabs"],
    optional_host_permissions: ["https://*/*", "http://*/*"],
  },
});
