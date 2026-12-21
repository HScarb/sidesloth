// Provider settings for tests: one provider, one model, any protocol.
import {
  defaultPrefs,
  type Model,
  type ModelPrefs,
  type Protocol,
  type Provider,
  type Target,
} from "../src/settings";

export const KEY = "sk-test-UNIQUEkey9f3b2";

export function model(id = "main-model", prefs: Partial<ModelPrefs> = {}): Model {
  return {
    id,
    enabled: true,
    source: "manual",
    listed: true,
    info: {},
    prefs: { ...defaultPrefs(), ...prefs },
  };
}

export function provider(over: Partial<Provider> = {}): Provider {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Test",
    enabled: true,
    protocol: "chat",
    endpoints: { chat: "https://provider.test/v1" },
    keys: [{ id: "k1", label: "main", key: KEY, enabled: true }],
    headers: [],
    models: [model()],
    fetchedAt: null,
    ...over,
  };
}

export function target(
  over: {
    protocol?: Protocol;
    provider?: Partial<Provider>;
    model?: Model;
    effort?: Target["effort"];
  } = {},
): Target {
  const protocol = over.protocol ?? "chat";
  const p = provider({
    protocol,
    endpoints: { [protocol]: ENDPOINTS[protocol] },
    ...over.provider,
  });
  return {
    provider: p,
    model: over.model ?? p.models[0] ?? model(),
    protocol,
    effort: over.effort ?? null,
  };
}

export const ENDPOINTS: Record<Protocol, string> = {
  chat: "https://provider.test/v1",
  responses: "https://provider.test/v1",
  anthropic: "https://relay.test/v1",
  gemini: "https://gemini.test/v1beta",
};
