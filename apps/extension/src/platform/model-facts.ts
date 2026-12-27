import { createModelCatalog } from "@sidesloth/llm/model-catalog";
import {
  type Model,
  type Provider,
  type ProviderSettings,
  protocolOf,
} from "@sidesloth/llm/settings";
import { browser } from "wxt/browser";

let lookup: ReturnType<typeof createModelCatalog> | undefined;
let loading: Promise<void> | undefined;

/** One package-local read per extension context, never part of the saved draft. */
export function loadModelFacts() {
  loading ??= (async () => {
    try {
      const response = await fetch(browser.runtime.getURL("/model-catalog.json" as "/"));
      if (response.ok) lookup = createModelCatalog(await response.json());
    } catch {
      // An unavailable index must not stop a configured provider from working.
    }
  })();
  return loading;
}

export function withFacts(provider: Provider, model: Model): Model {
  if (!lookup) return model;
  const endpoint = provider.endpoints[protocolOf(provider, model)] ?? "";
  return { ...model, known: lookup(model.id, endpoint) };
}

export function withProviderFacts(provider: Provider, enabledOnly = false): Provider {
  if (!lookup) return provider;
  return {
    ...provider,
    models: provider.models.map((m) => (enabledOnly && !m.enabled ? m : withFacts(provider, m))),
  };
}

/** The global picker and chat never need to resolve thousands of disabled models. */
export function withModelFacts(settings: ProviderSettings): ProviderSettings {
  return {
    ...settings,
    providers: settings.providers.map((p) => (p.enabled ? withProviderFacts(p, true) : p)),
  };
}
