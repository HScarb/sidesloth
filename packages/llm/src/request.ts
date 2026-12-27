// Shapes every request to a provider: the key's auth headers, the provider's
// own headers, the model's extra body, and the next key after a 401, 403 or
// 429. The provider packages are always given an empty key; the headers they
// derive from it are replaced here.
import { AUTH_HEADERS, authHeaders } from "./endpoints";
import type { ApiKey, Protocol, Provider } from "./settings";

const ROTATE = new Set([401, 403, 429]);
const HEADER_TIMEOUT_MS = 25_000;

/** The last key that worked for each provider, in memory only. */
const lastGood = new Map<string, string>();

export function usableKeys(provider: Pick<Provider, "keys">): ApiKey[] {
  return provider.keys.filter((key) => key.enabled && key.key);
}

/** Every value an error message must never show. */
export function secretsOf(provider: Pick<Provider, "keys" | "headers">): string[] {
  return [...provider.keys.map((k) => k.key), ...provider.headers.map((h) => h.value)];
}

// The worker must not wait 30s for a response. Bound each attempt, not the
// body stream: a long answer still needs to honour cancellation afterwards.
function withHeaderTimeout(send: typeof fetch): typeof fetch {
  return async (input, init) => {
    const timeout = new AbortController();
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal;
    const timer = setTimeout(() => {
      timeout.abort(new DOMException("Timed out waiting for response headers", "TimeoutError"));
    }, HEADER_TIMEOUT_MS);
    try {
      return await send(input, { ...init, signal });
    } finally {
      clearTimeout(timer);
    }
  };
}

function mergeBody(body: BodyInit | null | undefined, extra: Record<string, unknown> | undefined) {
  if (!extra || typeof body !== "string") return body;
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return body;
    return JSON.stringify({ ...parsed, ...extra });
  } catch {
    return body;
  }
}

export type ShapeOptions = {
  provider: Pick<Provider, "id" | "keys" | "headers">;
  protocol: Protocol;
  endpoint: string;
  send: typeof fetch;
  /** Merged into JSON POST bodies; wins on conflicts. */
  extraBody?: Record<string, unknown>;
  /** One authorization covers at most one actual HTTP attempt. */
  oneShot?: boolean;
  /** Use only these keys, in this order (testing one key). */
  keys?: ApiKey[];
  /** Send the key as a Bearer token even where the protocol wants its own header. */
  bearer?: boolean;
};

export function shapeFetch(opts: ShapeOptions): typeof fetch {
  const timed = withHeaderTimeout(opts.send);
  const { provider } = opts;
  let sent = false;
  return async (input, init = {}) => {
    if (opts.oneShot) {
      if (sent) throw Error("Authorization already used");
      sent = true;
    }
    const keys = opts.keys ?? usableKeys(provider);
    const remembered = opts.keys ? -1 : keys.findIndex((k) => k.id === lastGood.get(provider.id));
    const order = remembered > 0 ? [...keys.slice(remembered), ...keys.slice(0, remembered)] : keys;
    const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const body = method === "POST" ? mergeBody(init.body, opts.extraBody) : init.body;
    const attempts: (ApiKey | null)[] = order.length ? order : [null];
    for (const [index, key] of attempts.entries()) {
      const headers = new Headers(init.headers);
      for (const name of AUTH_HEADERS) headers.delete(name);
      const auth = key ? authHeaders(opts.protocol, opts.endpoint, key.key, opts.bearer) : {};
      for (const [name, value] of Object.entries(auth)) headers.set(name, value);
      for (const { name, value } of provider.headers) {
        if (!(name.toLowerCase() in auth)) headers.set(name, value);
      }
      const response = await timed(input, { ...init, headers, body });
      if (opts.oneShot || !ROTATE.has(response.status) || index === attempts.length - 1) {
        if (response.ok && key && !opts.keys) lastGood.set(provider.id, key.id);
        return response;
      }
      // Headers arrived, the body was never read: sending again is safe.
      await response.body?.cancel().catch(() => undefined);
    }
    throw new Error("unreachable");
  };
}
