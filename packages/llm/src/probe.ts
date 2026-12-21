// Which protocols a provider answers, and whether one key works. Each
// protocol is confirmed with its own smallest streamed request: a model list
// is only used to find a model to ask, since several protocols often share
// one list URL.
import { listModels } from "./catalog";
import { deriveEndpoint, missingV1, probeModel } from "./endpoints";
import { httpError } from "./errors";
import { probeText } from "./gateway";
import { secretsOf } from "./request";
import {
  type ApiKey,
  defaultPrefs,
  type Model,
  PROTOCOLS,
  type Protocol,
  type Provider,
  type Target,
} from "./settings";
import type { LlmError } from "./types";

export type Detection = {
  protocol: Protocol;
  endpoint: string;
  model: string | null;
  ms?: number;
  /** Absent on success; null when there was no model to ask. */
  error?: LlmError | null;
};

type Seen = { status: number; html: boolean };

/** Records what the last response was, to tell a web page from an API's reply. */
function watching(send: typeof fetch) {
  let seen: Seen | null = null;
  const wrapped: typeof fetch = async (input, init) => {
    const response = await send(input, init);
    const type = response.headers.get("content-type") ?? "";
    seen = { status: response.status, html: type.includes("text/html") };
    return response;
  };
  return { fetch: wrapped, seen: () => seen };
}

function modelFor(provider: Provider, id: string): Model {
  return (
    provider.models.find((m) => m.id === id) ?? {
      id,
      enabled: false,
      source: "manual",
      listed: false,
      info: {},
      prefs: defaultPrefs(),
    }
  );
}

function targetAt(provider: Provider, protocol: Protocol, endpoint: string, model: Model): Target {
  return {
    provider: { ...provider, protocol, endpoints: { [protocol]: endpoint } },
    model: { ...model, prefs: { ...model.prefs, protocol: "auto" } },
    protocol,
    effort: null,
  };
}

async function ask(
  provider: Provider,
  protocol: Protocol,
  endpoint: string,
  model: Model,
  opts: { fetch: typeof fetch; signal?: AbortSignal },
): Promise<{ detection: Detection; seen: Seen | null }> {
  const watched = watching(opts.fetch);
  const result = await probeText(targetAt(provider, protocol, endpoint, model), {
    fetch: watched.fetch,
    signal: opts.signal,
  });
  const seen = watched.seen();
  const base = { protocol, endpoint, model: model.id };
  if (seen?.html) {
    const error = httpError(
      seen.status === 200 ? 502 : seen.status,
      "a web page, not an API reply",
      secretsOf(provider),
    );
    return { detection: { ...base, error }, seen };
  }
  return {
    detection: result.ok ? { ...base, ms: result.ms } : { ...base, error: result.error },
    seen,
  };
}

/** Model ids to pick probes from when the user named none and the provider has none yet. */
async function listedIds(
  provider: Provider,
  endpoints: Partial<Record<Protocol, string>>,
  opts: { fetch: typeof fetch; signal?: AbortSignal },
) {
  const asked = (["chat", "anthropic", "gemini"] as const).filter((p) => endpoints[p]);
  const lists = await Promise.all(
    asked.map((protocol) =>
      listModels({ ...provider, endpoints: { [protocol]: endpoints[protocol] } }, protocol, opts),
    ),
  );
  return [...new Set(lists.flatMap((list) => (list.ok ? list.models.map((m) => m.id) : [])))];
}

export type DetectInput = {
  provider: Provider;
  /** The one URL the user typed; without it, the provider's own endpoints are asked as they are. */
  url?: string;
  /** The model the user typed to probe every protocol with. */
  model?: string;
  /** Model ids already known: enabled ones first, then the rest of the list. */
  candidates: readonly string[];
  fetch: typeof fetch;
  signal?: AbortSignal;
};

export async function detect(input: DetectInput): Promise<Detection[]> {
  const { provider, fetch, signal } = input;
  const endpoints: Partial<Record<Protocol, string>> = {};
  for (const protocol of PROTOCOLS) {
    const endpoint = input.url ? deriveEndpoint(input.url, protocol) : provider.endpoints[protocol];
    if (endpoint) endpoints[protocol] = endpoint;
  }
  const typed = input.model?.trim();
  let ids = [...input.candidates];
  if (!typed && !ids.length) ids = await listedIds(provider, endpoints, { fetch, signal });
  const opts = { fetch, signal };
  return Promise.all(
    PROTOCOLS.flatMap((protocol) => {
      const endpoint = endpoints[protocol];
      if (!endpoint) return [];
      return [
        (async (): Promise<Detection> => {
          const id = typed || probeModel(ids, protocol);
          if (!id) return { protocol, endpoint, model: null, error: null };
          const model = modelFor(provider, id);
          const first = await ask(provider, protocol, endpoint, model, opts);
          const v1 = missingV1(endpoint, protocol);
          const missed = first.seen && (first.seen.status === 404 || first.seen.html);
          if (!first.detection.error || !v1 || !missed || signal?.aborted) return first.detection;
          const second = await ask(provider, protocol, v1, model, opts);
          return second.detection.error ? first.detection : second.detection;
        })(),
      ];
    }),
  );
}

export type KeyTest = { ok: true; ms: number } | { ok: false; error: LlmError | null };

/** One key alone: list the models, or, where there is no list, ask the default protocol. */
export async function testKey(
  provider: Provider,
  key: ApiKey,
  opts: { fetch: typeof fetch; signal?: AbortSignal },
): Promise<KeyTest> {
  const started = performance.now();
  const alone = { ...provider, keys: [{ ...key, enabled: true }] };
  const protocol = provider.protocol;
  const list = await listModels(alone, protocol, { ...opts, keys: alone.keys });
  if (list.ok) return { ok: true, ms: Math.round(performance.now() - started) };
  if (list.error.status !== 404 && list.error.status !== 405) return list;
  const enabled = provider.models.filter((m) => m.enabled).map((m) => m.id);
  const id = probeModel(enabled.length ? enabled : provider.models.map((m) => m.id), protocol);
  if (!id) return { ok: false, error: null };
  const endpoint = provider.endpoints[protocol] ?? "";
  const result = await probeText(targetAt(alone, protocol, endpoint, modelFor(provider, id)), opts);
  return result;
}
