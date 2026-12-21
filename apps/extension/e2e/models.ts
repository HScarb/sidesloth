// Writes the three model settings keys the way the options page saves them.
import type { Page } from "@playwright/test";
import type { browser } from "wxt/browser";

declare const chrome: typeof browser;

export const PROVIDER_ID = "7d6c5b4a-3f2e-4d1c-8b0a-9f8e7d6c5b4a";

const prefs = {
  displayName: "",
  protocol: "auto",
  tools: "auto",
  reasoning: "auto",
  contextWindow: null,
  maxOutput: null,
  temperature: null,
  topP: null,
  extraBody: "",
};

export function providerSettings(opts: {
  endpoints: Record<string, string>;
  key?: string;
  models?: { id: string; protocol?: string }[];
}) {
  const protocol = Object.keys(opts.endpoints)[0] ?? "chat";
  return {
    version: 2,
    providers: [
      {
        id: PROVIDER_ID,
        name: "E2E",
        enabled: true,
        protocol,
        endpoints: opts.endpoints,
        keys: opts.key ? [{ id: "k1", label: "main", key: opts.key, enabled: true }] : [],
        headers: [],
        models: (opts.models ?? [{ id: "main-model" }]).map((m) => ({
          id: m.id,
          enabled: true,
          source: "manual",
          listed: false,
          info: {},
          prefs: { ...prefs, protocol: m.protocol ?? "auto" },
        })),
        fetchedAt: null,
      },
    ],
  };
}

export function storeModels(page: Page, settings: object, model = "main-model") {
  return page.evaluate(
    ([settings, choice]) =>
      chrome.storage.local.set({ providers: settings, "model-choice": choice }),
    [settings, { selected: { provider: PROVIDER_ID, model }, effort: {} }] as const,
  );
}
