import { describe, expect, test, vi } from "vitest";
import * as z from "zod/mini";
import { errorBody, fixture, replay } from "../test/replay";
import { KEY, model, target } from "../test/targets";
import { createLlm, FetchBlockedError, testModel } from "./index";
import type { Target } from "./settings";
import type { LlmEvent, StepEvent, StepRequest, StreamRequest } from "./types";

const config = target();

async function run(fetchFn: typeof fetch, over: Partial<StreamRequest> = {}, cfg: Target = config) {
  const events: LlmEvent[] = [];
  for await (const event of createLlm(cfg, { fetch: fetchFn }).stream({
    system: "system prompt",
    messages: [{ role: "user", content: "question" }],
    signal: new AbortController().signal,
    ...over,
  })) {
    events.push(event);
  }
  const end = events.at(-1);
  if (end?.type !== "end") throw new Error("stream did not end with an end event");
  const text = events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
  return { events, text, call: end.call };
}

// Quick retries: the AI SDK honours retry-after-ms for its single retry.
const fast = { "retry-after-ms": "1" };

describe("successful streams", () => {
  test("OpenAI: text in order, stop, usage with cached tokens, one request with stream usage on", async () => {
    const replayed = replay({ body: fixture("openai-stream.sse") });
    const { text, call, events } = await run(replayed.fetch);
    expect(text).toBe("The page explains fetch [1].");
    expect(events.filter((e) => e.type === "end")).toHaveLength(1);
    expect(call).toMatchObject({
      model: "Test / main-model",
      outcome: "success",
      finish: "stop",
      usage: { inputTokens: 1203, outputTokens: 9, cachedInputTokens: 1024 },
      error: null,
    });
    expect(call).not.toHaveProperty("tier");
    expect(call.firstTokenMs).toEqual(expect.any(Number));
    expect(replayed.requests).toHaveLength(1);
    const [request] = replayed.requests;
    expect(request?.url).toBe("https://provider.test/v1/chat/completions");
    expect(request?.body).toMatchObject({
      model: "main-model",
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: "system", content: "system prompt" },
        { role: "user", content: "question" },
      ],
    });
    expect(new Headers(request?.init.headers).get("authorization")).toBe(`Bearer ${KEY}`);
  });

  test("DeepSeek: length finish, its own cache-hit field becomes cachedInputTokens", async () => {
    const { text, call } = await run(replay({ body: fixture("deepseek-stream.sse") }).fetch);
    expect(text).toBe("本页介绍了图书馆改造[2]。");
    expect(call).toMatchObject({ outcome: "success", finish: "length" });
    expect(call.usage).toEqual({ inputTokens: 2100, outputTokens: 512, cachedInputTokens: 2048 });
  });

  test("Ollama: no usage reported means null usage, and an empty key sends no Authorization", async () => {
    const replayed = replay({ body: fixture("ollama-stream.sse") });
    const local = target({
      provider: { endpoints: { chat: "http://localhost:11434/v1" }, keys: [] },
    });
    const { text, call } = await run(replayed.fetch, {}, local);
    expect(text).toBe("Local answer.");
    expect(call.usage).toEqual({ inputTokens: null, outputTokens: null, cachedInputTokens: null });
    expect(new Headers(replayed.requests[0]?.init.headers).has("authorization")).toBe(false);
  });
});

describe("failures end with a typed record and never leak the key", () => {
  test("401 is auth, is not retried, and the echoed key is redacted everywhere", async () => {
    const replayed = replay({ status: 401, body: errorBody(401) });
    const logged = ["log", "info", "warn", "error", "debug"].map((name) =>
      vi.spyOn(console, name as "log").mockImplementation(() => undefined),
    );
    const result = await run(replayed.fetch);
    const printed = JSON.stringify(logged.flatMap((spy) => spy.mock.calls));
    for (const spy of logged) spy.mockRestore();
    expect(printed).not.toContain("UNIQUEkey9f3b2");
    expect(replayed.requests).toHaveLength(1);
    expect(result.call).toMatchObject({
      outcome: "failed",
      finish: null,
      error: { kind: "auth", status: 401 },
    });
    expect(JSON.stringify(result.events)).not.toContain("UNIQUEkey9f3b2");
  });

  test.each([401, 429, 503])(
    "one-shot HTTP %i never rotates keys, retries or echoes input",
    async (status) => {
      const cfg = target({
        provider: {
          keys: [
            ...config.provider.keys,
            { id: "second", label: "fallback", key: "second", enabled: true },
          ],
        },
      });
      const secret = "PRIVATE_NETWORK_SENTINEL";
      const body = JSON.stringify({ error: { message: secret, type: "invalid_request_error" } });
      const service = replay({ status, body, headers: fast });
      const result = await run(
        service.fetch,
        { oneShot: true, messages: [{ role: "user", content: secret }] },
        cfg,
      );
      expect(service.requests).toHaveLength(1);
      expect(JSON.stringify(service.requests[0]?.body)).toContain(secret);
      expect(result.call.error).toMatchObject({ status, message: "" });
      expect(JSON.stringify(result.events)).not.toContain(secret);
    },
  );

  test("one-shot calls never return private reasoning or let extraBody replace the input or model", async () => {
    const service = replay({ body: fixture("deepseek-reasoning-tool.sse") });
    const response = await run(service.fetch, { oneShot: true, reasoning: true });
    expect(response.events.some((event) => event.type === "reasoning")).toBe(false);
    for (const extra of [{ model: "other" }, { messages: [] }, { store: true }]) {
      const unsafe = target({
        model: {
          ...config.model,
          prefs: { ...config.model.prefs, extraBody: JSON.stringify(extra) },
        },
      });
      expect((await run(service.fetch, { oneShot: true }, unsafe)).call.outcome).toBe("failed");
    }
    expect(service.requests).toHaveLength(1);
  });

  test("429 is retried once, then rate-limit with the server's retry delay", async () => {
    const replayed = replay({
      status: 429,
      body: errorBody(429),
      headers: { "retry-after-ms": "5" },
    });
    const { call } = await run(replayed.fetch);
    expect(replayed.requests).toHaveLength(2);
    expect(call.error).toMatchObject({ kind: "rate-limit", status: 429, retryAfterMs: 5 });
  });

  test("408 becomes timeout and 503 becomes server, each after one retry", async () => {
    const timeout = replay({ status: 408, body: errorBody(408), headers: fast });
    expect((await run(timeout.fetch)).call.error).toMatchObject({ kind: "timeout", status: 408 });
    expect(timeout.requests).toHaveLength(2);
    const server = replay({ status: 503, body: errorBody(503), headers: fast });
    expect((await run(server.fetch)).call.error).toMatchObject({ kind: "server", status: 503 });
    expect(server.requests).toHaveLength(2);
  });

  test("a context-length 400 is told apart from other bad requests", async () => {
    const { call } = await run(replay({ status: 400, body: errorBody(400) }).fetch);
    expect(call.error).toMatchObject({ kind: "context-length", status: 400 });
    const other = await run(
      replay({ status: 404, body: '{"error":{"message":"no such model"}}' }).fetch,
    );
    expect(other.call.error).toMatchObject({ kind: "bad-request", status: 404 });
  });

  test("a stream cut off midway keeps the text so far and fails as network", async () => {
    const body = fixture("openai-stream.sse");
    const { text, call } = await run(replay({ body, cutAfter: body.indexOf(" [1]") }).fetch);
    expect(text).toBe("The page explains fetch");
    expect(call).toMatchObject({ outcome: "failed", error: { kind: "network" } });
  });

  test("a fetch the extension refuses is no-permission and sends nothing", async () => {
    let sent = 0;
    const blocked = (async () => {
      sent++;
      throw new FetchBlockedError(`origin not granted for ${KEY}`);
    }) as typeof fetch;
    const { call } = await run(blocked);
    expect(call.error).toMatchObject({ kind: "no-permission" });
    expect(call.error?.message).not.toContain(KEY);
    expect(sent).toBe(1);
  });
});

describe("cancellation", () => {
  test("aborting mid-stream ends as cancelled with no text after the abort", async () => {
    const controller = new AbortController();
    let chunks = 0;
    const replayed = replay({
      body: fixture("openai-stream.sse"),
      gate: async () => {
        chunks++;
        if (chunks === 8) controller.abort();
      },
    });
    const events: LlmEvent[] = [];
    let afterAbort = 0;
    for await (const event of createLlm(config, { fetch: replayed.fetch }).stream({
      system: "s",
      messages: [{ role: "user", content: "q" }],
      signal: controller.signal,
    })) {
      if (controller.signal.aborted && event.type === "text") afterAbort++;
      events.push(event);
    }
    expect(afterAbort).toBe(0);
    expect(events.at(-1)).toMatchObject({
      type: "end",
      call: { outcome: "cancelled", error: null, finish: null },
    });
  });

  test("an already aborted signal sends no request", async () => {
    const replayed = replay({ body: fixture("openai-stream.sse") });
    const controller = new AbortController();
    controller.abort();
    const { call } = await run(replayed.fetch, { signal: controller.signal });
    expect(call.outcome).toBe("cancelled");
    expect(replayed.requests).toHaveLength(0);
  });
});

// OpenAI chat completions stream with a function call split across two deltas.
const toolStream = `data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"ping","arguments":"{"}}]},"finish_reason":null}]}

data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"}"}}]},"finish_reason":null}]}

data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}

data: [DONE]

`;

async function step(fetch: typeof globalThis.fetch, over: Partial<StepRequest> = {}) {
  const events: StepEvent[] = [];
  for await (const event of createLlm(config, { fetch }).step({
    system: "system prompt",
    messages: [{ role: "user", content: "question" }],
    signal: new AbortController().signal,
    tools: { ping: { inputSchema: z.object({}) } },
    ...over,
  }))
    events.push(event);
  const end = events.at(-1);
  if (end?.type !== "end") throw new Error("step did not end with an end event");
  const snapshots = events.flatMap((e) => (e.type === "parts" ? [e.parts] : []));
  return { snapshots, parts: snapshots.at(-1), call: end.call };
}

describe("one Agent step", () => {
  test("streams independent snapshots and records the main model's finish and usage", async () => {
    const result = await step(replay({ body: fixture("openai-stream.sse") }).fetch);
    expect(result.snapshots).toContainEqual(
      expect.arrayContaining([expect.objectContaining({ text: "The page" })]),
    );
    expect(result.parts).toMatchObject([
      { type: "step-start" },
      { type: "text", text: "The page explains fetch [1].", state: "done" },
    ]);
    expect(result.call).toMatchObject({
      model: "Test / main-model",
      outcome: "success",
      finish: "stop",
      firstTokenMs: expect.any(Number),
      usage: { inputTokens: 1203, outputTokens: 9, cachedInputTokens: 1024 },
    });
    const filtered = fixture("openai-stream.sse").replace('"stop"', '"content_filter"');
    expect((await step(replay({ body: filtered }).fetch)).call.finish).toBe("content-filter");
  });

  test("hands a call over with its arguments checked, and never starts another model call", async () => {
    const provider = replay({ body: toolStream });
    const result = await step(provider.fetch);
    expect(result.parts).toMatchObject([
      { type: "step-start" },
      { type: "tool-ping", state: "input-available", toolCallId: "call_1", input: {} },
    ]);
    expect(result.call).toMatchObject({ outcome: "success", finish: "tool-calls" });
    expect(provider.requests).toHaveLength(1);
  });

  test("arguments that do not fit can be mended, and are kept when they cannot", async () => {
    const tools = { ping: { inputSchema: z.strictObject({ to: z.string() }) } };
    const mended = await step(replay({ body: toolStream }).fetch, {
      tools,
      repairInput: (name, input) => (name === "ping" && input === "{}" ? '{"to":"you"}' : null),
    });
    expect(mended.parts?.at(-1)).toMatchObject({ state: "input-available", input: { to: "you" } });
    const kept = await step(replay({ body: toolStream }).fetch, { tools, repairInput: () => null });
    expect(kept.parts?.at(-1)).toMatchObject({
      type: "tool-ping",
      state: "output-error",
      toolCallId: "call_1",
    });
    expect(kept.call.outcome).toBe("success");
  });

  test("aborting an in-flight step suppresses all later snapshots", async () => {
    const controller = new AbortController();
    const provider = replay({ body: fixture("openai-stream.sse") });
    const events = createLlm(config, provider).step({
      system: "s",
      messages: [{ role: "user", content: "q" }],
      tools: {},
      signal: controller.signal,
    });
    const received: StepEvent[] = [];
    for await (const event of events) {
      received.push(event);
      if (event.type === "parts") controller.abort();
    }
    expect(received).toMatchObject([
      { type: "parts" },
      { type: "end", call: { outcome: "cancelled", error: null } },
    ]);
  });

  test("redacts errors, observes retries and never starts a cancelled step", async () => {
    const failed = replay(
      { status: 503, body: errorBody(503), headers: fast },
      { status: 401, body: errorBody(401) },
    );
    const result = await step(failed.fetch);
    expect(failed.requests).toHaveLength(2);
    expect(result.call).toMatchObject({ outcome: "failed", error: { kind: "auth" } });
    expect(JSON.stringify(result)).not.toContain("UNIQUEkey9f3b2");
    const cancelled = await step(failed.fetch, { signal: AbortSignal.abort() });
    expect(cancelled.call).toMatchObject({ outcome: "cancelled", error: null });
    expect(failed.requests).toHaveLength(2);
  });
});

test.each([
  { name: "stream", invoke: run },
  { name: "step", invoke: step },
])("$name: no headers in 25s aborts as timeout, not user cancellation", async ({ invoke }) => {
  vi.useFakeTimers();
  const caller = new AbortController();
  try {
    let ready: (signal: AbortSignal) => void;
    const started = new Promise<AbortSignal>((resolve) => {
      ready = resolve;
    });
    const pending = invoke(
      async (_, init) =>
        new Promise((_, reject) => {
          if (!init?.signal) throw new Error("missing fetch signal");
          const signal = init.signal;
          ready(signal);
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
      { signal: caller.signal },
    );
    const signal = await started;
    await vi.advanceTimersByTimeAsync(24_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    expect((await pending).call).toMatchObject({
      outcome: "failed",
      error: { kind: "timeout", status: null },
    });
    expect(caller.signal.aborted).toBe(false);
  } finally {
    caller.abort();
    vi.useRealTimers();
  }
});

test("the 25s limit no longer applies after headers arrive", async () => {
  vi.useFakeTimers();
  try {
    let first = true;
    const slow = replay({
      body: fixture("ollama-stream.sse"),
      gate: async () => {
        if (first) await vi.advanceTimersByTimeAsync(30_000);
        first = false;
      },
    });
    expect((await run(slow.fetch)).text).toBe("Local answer.");
  } finally {
    vi.useRealTimers();
  }
});

test("testModel tries exactly one harmless required tool and falls back to auto only on 400", async () => {
  const unsupported = { status: 400, body: '{"error":{"message":"tools not supported"}}' };
  const supported = replay({ body: toolStream });
  expect(await testModel(config, supported)).toMatchObject({
    ok: true,
    toolCalls: true,
    protocol: "chat",
    ms: expect.any(Number),
  });
  expect(supported.requests.map((r) => r.body.tool_choice)).toEqual(["required"]);
  const provider = replay(unsupported, { body: toolStream });
  expect(await testModel(config, provider)).toMatchObject({ ok: true, toolCalls: true });
  expect(provider.requests.map((r) => r.body.tool_choice)).toEqual(["required", "auto"]);
  expect(provider.requests[0]?.body.tools).toMatchObject([
    { type: "function", function: { name: "ping" } },
  ]);
  const noTools = replay(unsupported);
  expect(await testModel(config, noTools)).toMatchObject({ ok: true, toolCalls: false });
  expect(noTools.requests).toHaveLength(2);
  const textOnly = replay(unsupported, { body: fixture("ollama-stream.sse") });
  expect(await testModel(config, textOnly)).toEqual({
    ok: true,
    ms: expect.any(Number),
    protocol: "chat",
  });
  expect(textOnly.requests).toHaveLength(2);
  const badModel = replay({ status: 400, body: '{"error":{"message":"no such model"}}' });
  expect(await testModel(config, badModel)).toMatchObject({
    ok: false,
    error: { kind: "bad-request" },
  });
  const auth = replay({ status: 401, body: errorBody(401) });
  const failed = await testModel(config, auth);
  expect(failed).toMatchObject({ ok: false, error: { kind: "auth" } });
  expect(auth.requests).toHaveLength(1);
  expect(JSON.stringify(failed)).not.toContain("UNIQUEkey9f3b2");
});

test.each([
  ["text that looks like a tool", fixture("ollama-stream.sse").replace("Local", "ping({})")],
  ["length finish", fixture("deepseek-stream.sse")],
  [
    "only thinking before the token limit",
    fixture("deepseek-reasoning-tool.sse")
      .replace(/^data: .*"delta":\{"tool_calls".*$/m, "")
      .replace('"finish_reason":"tool_calls"', '"finish_reason":"length"'),
  ],
  ["incomplete ping", toolStream.replace('"arguments":"}"', '"arguments":""')],
  [
    "token limit before any arguments",
    toolStream
      .replace(/"arguments":"[{}]"/g, '"arguments":""')
      .replace('"finish_reason":"tool_calls"', '"finish_reason":"length"'),
  ],
  ["another tool", toolStream.replace('"ping"', '"pong"')],
])("testModel: %s leaves support unknown without retrying", async (_, body) => {
  const provider = replay({ body });
  expect(await testModel(config, provider)).toEqual({
    ok: true,
    ms: expect.any(Number),
    protocol: "chat",
  });
  expect(provider.requests).toHaveLength(1);
  expect(provider.requests[0]?.body.max_tokens).toBe(16);
});

test.each([
  "tool_choice is not supported",
  "Invalid schema for tool 'ping'",
  "Unsupported parameter: tools[0].function.strict",
  "This model does not support tools with thinking enabled",
])("testModel: a 400 for %s is not evidence against tool support", async (message) => {
  const provider = replay({ status: 400, body: JSON.stringify({ error: { message } }) });
  expect(await testModel(config, provider)).toMatchObject({
    ok: false,
    error: { kind: "bad-request", status: 400 },
  });
  expect(provider.requests).toHaveLength(2);
});

test.each(["This model does not support tool calling", "Function calling is not supported"])(
  "testModel: an explicit 400 for %s confirms lack of tool support",
  async (message) => {
    const provider = replay({ status: 400, body: JSON.stringify({ error: { message } }) });
    expect(await testModel(config, provider)).toMatchObject({ ok: true, toolCalls: false });
  },
);

test("testModel disables DeepSeek thinking without overriding the model's own body", async () => {
  for (const type of ["disabled", "enabled"]) {
    const extraBody = type === "enabled" ? '{"thinking":{"type":"enabled"}}' : "";
    const t = target({
      model: model("deepseek/deepseek-v4.1-flash", { extraBody }),
      effort: "max",
    });
    const provider = replay({ body: toolStream });
    expect(await testModel(t, provider)).toMatchObject({ ok: true, toolCalls: true });
    expect(provider.requests[0]?.body).toMatchObject({ thinking: { type }, max_tokens: 16 });
    expect(provider.requests[0]?.body).not.toHaveProperty("reasoning_effort");
    expect(provider.requests).toHaveLength(1);
  }
});

test("DeepSeek aliases use model facts; a model that always thinks gets no off switch", async () => {
  for (const alwaysThinks of [false, true]) {
    const alias = model("relay-alias");
    alias.info = { family: "deepseek-flash", reasoning: true, alwaysThinks };
    const provider = replay({ body: toolStream });
    await testModel(target({ model: alias }), provider);
    expect(provider.requests[0]?.body.thinking).toEqual(
      alwaysThinks ? undefined : { type: "disabled" },
    );
  }
});

test("testModel sends the model's extra body and the provider's headers like a real call", async () => {
  const replayed = replay({ body: toolStream });
  const withExtras = target({
    provider: { headers: [{ name: "X-Team", value: "secret-team-header" }] },
    model: { ...config.model, prefs: { ...config.model.prefs, extraBody: '{"seed":7}' } },
  });
  await testModel(withExtras, replayed);
  expect(replayed.requests[0]?.body).toMatchObject({ seed: 7 });
  expect(new Headers(replayed.requests[0]?.init.headers).get("x-team")).toBe("secret-team-header");
});
