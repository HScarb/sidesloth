import { describe, expect, test, vi } from "vitest";
import { errorBody, fixture, replay } from "../test/replay";
import { KEY, model, target } from "../test/targets";
import { createLlm, redact } from "./index";
import type { ApiKey, Target } from "./settings";

const keys: ApiKey[] = [
  { id: "a", label: "personal", key: "sk-first-AAAAAAAA", enabled: true },
  { id: "b", label: "team", key: "sk-second-BBBBBBBB", enabled: true },
  { id: "c", label: "spare", key: "sk-third-CCCCCCCC", enabled: true },
];
let providerIds = 0;
// Each test gets its own provider id: the last good key is remembered per provider.
const withKeys = (list: ApiKey[], over: Partial<Target["provider"]> = {}) =>
  target({ provider: { id: `provider-${++providerIds}`, keys: list, ...over } });

async function ask(t: Target, fetch: typeof globalThis.fetch) {
  for await (const event of createLlm(t, { fetch }).stream({
    system: "s",
    messages: [{ role: "user", content: "q" }],
    signal: new AbortController().signal,
  }))
    if (event.type === "end") return event.call;
  throw new Error("no end");
}
const bearer = (init?: RequestInit) => new Headers(init?.headers).get("authorization");

describe("several keys", () => {
  test("401, 403 and 429 move on to the next key and send the same request again", async () => {
    const replayed = replay(
      { status: 401, body: errorBody(401) },
      { status: 429, body: errorBody(429) },
      { body: fixture("ollama-stream.sse") },
    );
    const call = await ask(withKeys(keys), replayed.fetch);
    expect(call.outcome).toBe("success");
    expect(replayed.requests.map((r) => bearer(r.init))).toEqual(
      keys.map((k) => `Bearer ${k.key}`),
    );
    expect(replayed.requests[2]?.body).toEqual(replayed.requests[0]?.body);
  });

  test("the next call starts from the key that worked last time", async () => {
    const t = withKeys(keys);
    await ask(t, replay({ status: 403, body: "{}" }, { body: fixture("ollama-stream.sse") }).fetch);
    const next = replay({ body: fixture("ollama-stream.sse") });
    await ask(t, next.fetch);
    expect(bearer(next.requests[0]?.init)).toBe(`Bearer ${keys[1]?.key}`);
  });

  test("disabled keys are skipped; other errors do not change keys", async () => {
    const list = keys.map((k, i) => (i === 0 ? { ...k, enabled: false } : k));
    const replayed = replay({ status: 400, body: '{"error":{"message":"bad"}}' });
    const call = await ask(withKeys(list), replayed.fetch);
    expect(replayed.requests.map((r) => bearer(r.init))).toEqual([`Bearer ${keys[1]?.key}`]);
    expect(call.error).toMatchObject({ kind: "bad-request" });
  });

  test("when every key fails, the last answer is the error; all-429 is retried once by the SDK", async () => {
    const auth = replay(
      { status: 401, body: errorBody(401) },
      { status: 403, body: errorBody(401) },
    );
    expect((await ask(withKeys(keys.slice(0, 2)), auth.fetch)).error).toMatchObject({
      kind: "auth",
      status: 403,
    });
    expect(auth.requests).toHaveLength(2);
    const limited = replay({
      status: 429,
      body: errorBody(429),
      headers: { "retry-after-ms": "1" },
    });
    const call = await ask(withKeys(keys.slice(0, 2)), limited.fetch);
    expect(call.error).toMatchObject({ kind: "rate-limit" });
    expect(limited.requests).toHaveLength(4);
  });

  test("each attempt gets its own 25 seconds to answer", async () => {
    vi.useFakeTimers();
    try {
      let attempt = 0;
      const pending = ask(withKeys(keys.slice(0, 2)), (async (_input, init) => {
        attempt++;
        if (attempt === 1) return new Response(errorBody(401), { status: 401 });
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        });
      }) as typeof fetch);
      await vi.advanceTimersByTimeAsync(24_999);
      expect(attempt).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toMatchObject({ outcome: "failed", error: { kind: "timeout" } });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("headers and body", () => {
  test("the provider's headers are added but never replace the auth header", async () => {
    const replayed = replay({ body: fixture("ollama-stream.sse") });
    await ask(
      target({
        provider: {
          headers: [
            { name: "Authorization", value: "Bearer not-mine" },
            { name: "X-Org", value: "org-1234" },
          ],
        },
      }),
      replayed.fetch,
    );
    const headers = new Headers(replayed.requests[0]?.init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(headers.get("x-org")).toBe("org-1234");
  });

  test("without a key, a header the user set for auth is sent", async () => {
    const replayed = replay({ body: fixture("ollama-stream.sse") });
    await ask(
      target({ provider: { keys: [], headers: [{ name: "Authorization", value: "Basic abc" }] } }),
      replayed.fetch,
    );
    expect(bearer(replayed.requests[0]?.init)).toBe("Basic abc");
  });

  test("the extra body is merged at the top level and wins", async () => {
    const replayed = replay({ body: fixture("ollama-stream.sse") });
    await ask(
      target({ model: model("main-model", { extraBody: '{"model":"override","think":false}' }) }),
      replayed.fetch,
    );
    expect(replayed.requests[0]?.body).toMatchObject({
      model: "override",
      think: false,
      stream: true,
    });
  });
});

test("errors never show any key or header value of the provider", async () => {
  const echo = `bad keys ${keys.map((k) => k.key).join(" ")} and header org-secret-value`;
  const replayed = replay({ status: 400, body: JSON.stringify({ error: { message: echo } }) });
  const call = await ask(
    withKeys(keys, { headers: [{ name: "X-Org", value: "org-secret-value" }] }),
    replayed.fetch,
  );
  const text = JSON.stringify(call);
  for (const secret of [...keys.map((k) => k.key), "org-secret-value"])
    expect(text).not.toContain(secret);
  expect(redact("x secret-a y", ["secret-a", "secret-a-longer"])).toBe("x [redacted] y");
});
