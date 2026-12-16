import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

export function extensionConfig(withTabs: boolean) {
  return defineConfig({
    outDirTemplate: withTabs ? "{{browser}}-mv{{manifestVersion}}-tabs" : undefined,
    modules: ["@wxt-dev/module-solid"],
    imports: false,
    vite: () => ({ plugins: [tailwindcss()], build: { target: "chrome116" } }),
    manifest: {
      name: "__MSG_app_name__",
      default_locale: "en",
      minimum_chrome_version: "116",
      action: {},
      permissions: [
        "sidePanel",
        "storage",
        "scripting",
        "activeTab",
        ...(withTabs ? ["tabs"] : []),
      ],
      optional_host_permissions: ["https://*/*", "http://*/*"],
    },
  });
}

export default extensionConfig(false);
