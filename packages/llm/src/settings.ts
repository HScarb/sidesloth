// The three stored keys and what can be derived from them without a browser:
// providers (written only by the options page), model-choice (the model in use
// and each model's reasoning effort) and provider-status (test results).
import * as z from "zod/mini";

export const PROTOCOLS = ["chat", "responses", "anthropic", "gemini"] as const;
export type Protocol = (typeof PROTOCOLS)[number];
export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
const effort = z.enum(EFFORTS);
const count = z.optional(z.int().check(z.positive()));
const flag = z.optional(z.boolean());
const modelInfoSchema = z.object({
  name: z.optional(z.string()),
  maker: z.optional(z.string()),
  family: z.optional(z.string()),
  released: z.optional(z.string()),
  contextWindow: count,
  maxOutput: count,
  tools: flag,
  images: flag,
  pdf: flag,
  reasoning: flag,
  toggle: flag,
  budget: flag,
  alwaysThinks: flag,
  // Missing means unknown; [] means this model has no levels to choose from.
  efforts: z.optional(z.array(effort)),
});
export type ModelInfo = z.infer<typeof modelInfoSchema>;
export type Tri = "auto" | "yes" | "no";

export type ModelPrefs = {
  displayName: string;
  protocol: Protocol | "auto";
  tools: Tri;
  reasoning: Tri;
  images: Tri;
  pdf: Tri;
  contextWindow: number | null;
  maxOutput: number | null;
  /** null: not sent. */
  temperature: number | null;
  topP: number | null;
  /** A JSON object's text merged into the request body; "" for none. */
  extraBody: string;
};
export type Model = {
  /** Sent to the provider; unique within a provider. */
  id: string;
  /** Shown in the side panel's model menu. */
  enabled: boolean;
  source: "list" | "manual";
  /** Still in the provider's most recent list. */
  listed: boolean;
  /** Only what the provider's own list says. */
  info: ModelInfo;
  /** Supplied at read time from the packaged index. Never stored in providers. */
  known?: ModelInfo;
  prefs: ModelPrefs;
};
export type ApiKey = { id: string; label: string; key: string; enabled: boolean };
export type Provider = {
  id: string;
  name: string;
  enabled: boolean;
  /** The default protocol; it always has an endpoint. */
  protocol: Protocol;
  /** Each protocol's provider-package baseURL. */
  endpoints: Partial<Record<Protocol, string>>;
  keys: ApiKey[];
  headers: { name: string; value: string }[];
  models: Model[];
  fetchedAt: number | null;
};
export type ProviderSettings = { version: 2; providers: Provider[] };
export type ModelRef = { provider: string; model: string };
export type ModelChoice = {
  selected: ModelRef | null;
  /** Keyed by effortKey(provider, model); no entry is the default (nothing sent). */
  effort: Record<string, Effort>;
};
export type TestResult = { ok: boolean; ms?: number; error?: string; testedAt: number };
export type ModelStatus = TestResult & {
  protocol?: Protocol;
  endpoint?: string;
  toolCalls?: boolean;
};
export type ProviderStatus = Record<
  string,
  { keys: Record<string, TestResult>; models: Record<string, ModelStatus> }
>;

export const PROVIDERS_KEY = "providers";
export const CHOICE_KEY = "model-choice";
export const STATUS_KEY = "provider-status";
export const LEGACY_KEYS = ["settings", "capabilities"];

export const EMPTY_SETTINGS: ProviderSettings = { version: 2, providers: [] };
export const EMPTY_CHOICE: ModelChoice = { selected: null, effort: {} };

export function isHttpUrl(value: string) {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** "" or the text of a JSON object. */
export function parseExtraBody(text: string): Record<string, unknown> | null | undefined {
  if (!text.trim()) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const protocol = z.enum(PROTOCOLS);
const tri = z.enum(["auto", "yes", "no"]);
const id = z.string().check(z.minLength(1));
const url = z.string().check(z.refine(isHttpUrl, "must be an http(s) URL"));
const positive = z.nullable(z.int().check(z.positive()));
const prefsSchema = z.object({
  displayName: z.string(),
  protocol: z.union([protocol, z.literal("auto")]),
  tools: tri,
  reasoning: tri,
  // Added later: settings saved without them must stay readable.
  images: z._default(tri, "auto"),
  pdf: z._default(tri, "auto"),
  contextWindow: positive,
  maxOutput: positive,
  temperature: z.nullable(z.number().check(z.minimum(0), z.maximum(2))),
  topP: z.nullable(z.number().check(z.minimum(0), z.maximum(1))),
  extraBody: z
    .string()
    .check(z.refine((text) => parseExtraBody(text) !== null, "must be a JSON object")),
});
const modelSchema = z.object({
  id: z.string().check(z.trim(), z.minLength(1)),
  enabled: z.boolean(),
  source: z.enum(["list", "manual"]),
  listed: z.boolean(),
  info: modelInfoSchema,
  prefs: prefsSchema,
});
const providerSchema = z
  .object({
    id,
    name: z.string().check(z.trim(), z.minLength(1)),
    enabled: z.boolean(),
    protocol,
    endpoints: z.partialRecord(protocol, url),
    keys: z.array(
      z.object({
        id,
        label: z.string(),
        key: z.string().check(z.minLength(1)),
        enabled: z.boolean(),
      }),
    ),
    headers: z.array(
      z.object({
        name: z.string().check(z.regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/)),
        value: z.string(),
      }),
    ),
    models: z.array(modelSchema),
    fetchedAt: z.nullable(z.number()),
  })
  .check(
    z.refine(
      (p) => p.endpoints[p.protocol] !== undefined,
      "the default protocol needs an endpoint",
    ),
    z.refine((p) => new Set(p.models.map((m) => m.id)).size === p.models.length, "duplicate model"),
  );
export const providerSettingsSchema: z.ZodMiniType<ProviderSettings> = z.object({
  version: z.literal(2),
  providers: z
    .array(providerSchema)
    .check(z.refine((list) => new Set(list.map((p) => p.id)).size === list.length)),
});
export const modelChoiceSchema: z.ZodMiniType<ModelChoice> = z.object({
  selected: z.nullable(z.object({ provider: id, model: id })),
  effort: z.record(z.string(), effort),
});
const result = {
  ok: z.boolean(),
  ms: z.optional(z.number()),
  error: z.optional(z.string()),
  testedAt: z.number(),
};
export const providerStatusSchema: z.ZodMiniType<ProviderStatus> = z.record(
  z.string(),
  z.object({
    keys: z.record(z.string(), z.object(result)),
    models: z.record(
      z.string(),
      z.object({
        ...result,
        protocol: z.optional(protocol),
        endpoint: z.optional(z.string()),
        toolCalls: flag,
      }),
    ),
  }),
);

export function defaultPrefs(): ModelPrefs {
  return {
    displayName: "",
    protocol: "auto",
    tools: "auto",
    reasoning: "auto",
    images: "auto",
    pdf: "auto",
    contextWindow: null,
    maxOutput: null,
    temperature: null,
    topP: null,
    extraBody: "",
  };
}

/** The provider id is a UUID without "/"; a model id may contain one (openai/gpt-4o). */
export const effortKey = (provider: string, model: string) => `${provider}/${model}`;
export function parseEffortKey(key: string): ModelRef | null {
  const at = key.indexOf("/");
  return at > 0 && at < key.length - 1
    ? { provider: key.slice(0, at), model: key.slice(at + 1) }
    : null;
}

/** A list can say text-only even when other hosts serve a vision model under this ID. */
export function modelInfo(model: Model): ModelInfo {
  const { info, known } = model;
  if (!known) return info;
  const merged = { ...known, ...info };
  if (info.name === model.id && known.name) merged.name = known.name;
  // A channel that explicitly denies reasoning must not inherit another host's levels.
  if (info.reasoning === false) merged.efforts = [];
  return merged;
}

export const displayName = (model: Model) =>
  model.prefs.displayName.trim() || modelInfo(model).name || model.id;
export const protocolOf = (provider: Provider, model: Model): Protocol =>
  model.prefs.protocol === "auto" || !provider.endpoints[model.prefs.protocol]
    ? provider.protocol
    : model.prefs.protocol;

const tristate = (value: Tri, fallback: boolean | undefined) =>
  value === "auto" ? fallback : value === "yes";

/** No userinfo, query string or fragment in test results. */
export function testEndpoint(provider: Provider, protocol: Protocol) {
  const value = provider.endpoints[protocol];
  if (!value || !isHttpUrl(value)) return undefined;
  const url = new URL(value);
  return url.origin + url.pathname;
}

export function testedTools(model: Model, status?: ModelStatus, provider?: Provider) {
  if (!status?.ok || status.toolCalls === undefined) return undefined;
  if (provider && status.protocol) {
    if (status.protocol !== protocolOf(provider, model)) return undefined;
    if (status.endpoint && status.endpoint !== testEndpoint(provider, status.protocol))
      return undefined;
  }
  // Earlier tests counted a truncated response as a rejection. A positive declaration
  // beats this ambiguous legacy result until the next conclusive test.
  if (!status.endpoint && !status.toolCalls && modelInfo(model).tools) return undefined;
  return status.toolCalls;
}

/** undefined is unknown: Agent mode stays available and finds out on its first step. */
export const toolSupport = (model: Model, status?: ModelStatus, provider?: Provider) =>
  tristate(model.prefs.tools, testedTools(model, status, provider) ?? modelInfo(model).tools);
export const reasoningSupport = (model: Model) =>
  tristate(model.prefs.reasoning, modelInfo(model).reasoning);
/** undefined is unknown: the file is sent, and the provider may refuse it. */
export const imageSupport = (model: Model) => tristate(model.prefs.images, modelInfo(model).images);
export const pdfSupport = (model: Model) => tristate(model.prefs.pdf, modelInfo(model).pdf);
export const contextWindowOf = (model: Model) =>
  model.prefs.contextWindow ?? modelInfo(model).contextWindow ?? null;

const MANUAL_EFFORTS: readonly Effort[] = ["low", "medium", "high"];

export function effortOptions(model: Model, provider: Provider): readonly Effort[] {
  if (reasoningSupport(model) === false) return [];
  const info = modelInfo(model);
  const protocol = protocolOf(provider, model);
  // An unknown relay can still be configured by hand. A switch or a token
  // budget is not a list of supported reasoning levels.
  const levels =
    info.efforts ?? (info.toggle || info.budget || info.alwaysThinks ? [] : MANUAL_EFFORTS);
  return levels.filter((level) => {
    if (level === "none" && info.alwaysThinks) return false;
    if (protocol === "anthropic") return level !== "minimal";
    if (protocol === "gemini")
      return level !== "max" && (level !== "none" || /gemini-2\.5-flash/i.test(model.id));
    return true;
  });
}

export function effectiveEffort(
  model: Model,
  provider: Provider,
  choice: ModelChoice,
): Effort | null {
  const saved = choice.effort[effortKey(provider.id, model.id)];
  return saved && effortOptions(model, provider).includes(saved) ? saved : null;
}

/** One model call's provider, model, protocol and the reasoning effort in force. */
export type Target = {
  provider: Provider;
  model: Model;
  protocol: Protocol;
  effort: Effort | null;
};

export function findModel(settings: ProviderSettings, ref: ModelRef | null) {
  if (!ref) return null;
  const provider = settings.providers.find((p) => p.id === ref.provider && p.enabled);
  const model = provider?.models.find((m) => m.id === ref.model && m.enabled);
  return provider && model ? { provider, model } : null;
}

/** null when nothing usable is selected: missing, disabled or not enabled counts as no choice. */
export function resolveTarget(
  settings: ProviderSettings,
  choice: ModelChoice,
  decorate?: (provider: Provider, model: Model) => Model,
): Target | null {
  const found = findModel(settings, choice.selected);
  if (!found) return null;
  const { provider } = found;
  const model = decorate ? decorate(provider, found.model) : found.model;
  const effort = effectiveEffort(model, provider, choice);
  return { provider, model, protocol: protocolOf(provider, model), effort };
}

export const originOf = (url: string) => new URL(url).origin;

/** Every origin this provider's requests may go to. */
export function providerOrigins(provider: Pick<Provider, "endpoints">): string[] {
  const origins = new Set<string>();
  for (const endpoint of Object.values(provider.endpoints)) {
    if (endpoint && isHttpUrl(endpoint)) origins.add(originOf(endpoint));
  }
  return [...origins];
}

/** A one-model target for Node evals and benches: no options page, no stored settings. */
export function targetFor(opts: {
  baseURL: string;
  apiKey: string;
  model: string;
  protocol?: Protocol;
  name?: string;
}): Target {
  const protocol = opts.protocol ?? "chat";
  const model: Model = {
    id: opts.model,
    enabled: true,
    source: "manual",
    listed: false,
    info: {},
    prefs: defaultPrefs(),
  };
  return {
    provider: {
      id: "eval",
      name: opts.name ?? new URL(opts.baseURL).host,
      enabled: true,
      protocol,
      endpoints: { [protocol]: opts.baseURL },
      keys: opts.apiKey ? [{ id: "key", label: "", key: opts.apiKey, enabled: true }] : [],
      headers: [],
      models: [model],
      fetchedAt: null,
    },
    model,
    protocol,
    effort: null,
  };
}
