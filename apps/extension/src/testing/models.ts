// Model settings for extension tests: one provider with one enabled model.
import {
  defaultPrefs,
  type Model,
  type ModelChoice,
  type Provider,
  type ProviderStatus,
  type Target,
} from "@sidesloth/llm";
import type { ModelsRead } from "../platform/settings";

export const PROVIDER_ID = "0b8f5c2a-3d4e-4f60-8a71-9b2c3d4e5f60";

export function testModel(id = "test", over: Partial<Model> = {}): Model {
  return {
    id,
    enabled: true,
    source: "manual",
    listed: true,
    info: {},
    prefs: defaultPrefs(),
    ...over,
  };
}

export function testProvider(over: Partial<Provider> = {}): Provider {
  return {
    id: PROVIDER_ID,
    name: "Test",
    enabled: true,
    protocol: "chat",
    endpoints: { chat: "https://model.test/v1" },
    keys: [],
    headers: [],
    models: [testModel()],
    fetchedAt: null,
    ...over,
  };
}

export function testTarget(over: Partial<Target> = {}): Target {
  const provider = over.provider ?? testProvider();
  return {
    provider,
    model: provider.models[0] ?? testModel(),
    protocol: "chat",
    effort: null,
    ...over,
  };
}

export function modelsRead(
  providers: Provider[] = [testProvider()],
  choice: ModelChoice = { selected: { provider: PROVIDER_ID, model: "test" }, effort: {} },
  results: ProviderStatus = {},
): ModelsRead {
  return { status: "ok", settings: { version: 2, providers }, choice, results };
}
