import { describe, expect, test, vi } from "vitest";
import * as z from "zod/mini";
import { errorBody, fixture, replay } from "../test/replay";
import { checkProvider, createLlm, FetchBlockedError, providerConfigSchema } from "./index";
import type { LlmEvent, ProviderConfig, StepEvent, StepRequest, StreamRequest } from "./types";

const KEY = "sk-test-UNIQUEkey9f3b2";
const config: ProviderConfig = {
  kind: "openai-compatible",
  baseURL: "https://provider.test/v1",
  apiKey: KEY,
  mainModel: "main-model",
  cheapModel: null,
};

async function run(fetchFn: typeof fetch, over: Partial<StreamRequest> = {}, cfg = config) {
  const events: LlmEvent[] = [];
  for await (const event of createLlm(cfg, { fetch: fetchFn }).stream({
    tier: "main",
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
      model: "main-model",
      tier: "main",
      outcome: "success",
      finish: "stop",
      usage: { inputTokens: 1203, outputTokens: 9, cachedInputTokens: 1024 },
      error: null,
    });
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
    const local = { ...config, baseURL: "http://localhost:11434/v1", apiKey: "" };
    const { text, call } = await run(replayed.fetch, {}, local);
    expect(text).toBe("Local answer.");
    expect(call.usage).toEqual({ inputTokens: null, outputTokens: null, cachedInputTokens: null });
    expect(new Headers(replayed.requests[0]?.init.headers).has("authorization")).toBe(false);
  });

  test("the cheap tier uses the cheap model, or the main model when none is set", async () => {
    const both = { ...config, cheapModel: "cheap-model" };
    const withCheap = replay({ body: fixture("ollama-stream.sse") });
    expect((await run(withCheap.fetch, { tier: "cheap" }, both)).call).toMatchObject({
      model: "cheap-model",
      tier: "cheap",
    });
    expect(withCheap.requests[0]?.body.model).toBe("cheap-model");
    const fallback = replay({ body: fixture("ollama-stream.sse") });
    expect((await run(fallback.fetch, { tier: "cheap" })).call.model).toBe("main-model");
    expect(fallback.requests[0]?.body.model).toBe("main-model");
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
      tier: "main",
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
    tools: { ping: { inputSchema: z.object({}), execute: async () => "pong" } },
    toolApproval: () => undefined,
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
      model: "main-model",
      tier: "main",
      outcome: "success",
      finish: "stop",
      firstTokenMs: expect.any(Number),
      usage: { inputTokens: 1203, outputTokens: 9, cachedInputTokens: 1024 },
    });
    const filtered = fixture("openai-stream.sse").replace('"stop"', '"content_filter"');
    expect((await step(replay({ body: filtered }).fetch)).call.finish).toBe("content-filter");
  });

  test("executes a tool once without starting another model call, or waits for approval", async () => {
    const exec = vi.fn(async () => "pong");
    const tools = { ping: { inputSchema: z.object({}), execute: exec } };
    const provider = replay({ body: toolStream });
    const waiting = await step(provider.fetch, {
      tools,
      toolApproval: async () => ({ type: "user-approval" as const, reason: "permission" }),
    });
    expect(waiting.parts).toMatchObject([
      { type: "step-start" },
      {
        type: "tool-ping",
        state: "approval-requested",
        toolCallId: "call_1",
        approval: { requestReason: "permission" },
      },
    ]);
    expect(exec).not.toHaveBeenCalled();
    const result = await step(provider.fetch, { tools });
    expect(exec).toHaveBeenCalledTimes(1);
    expect(result.parts).toMatchObject([
      { type: "step-start" },
      { type: "tool-ping", state: "output-available", output: "pong" },
    ]);
    expect(result.call).toMatchObject({ outcome: "success", finish: "tool-calls" });
    expect(provider.requests).toHaveLength(2);
  });

  test.each([true, false])(
    "resumes a pending tool (approved: %s) before the new step",
    async (approved) => {
      const approval = { id: "approval1", approved };
      const call = { toolCallId: "call_1", toolName: "ping", input: {} };
      const pending = {
        type: "tool-ping",
        toolCallId: call.toolCallId,
        input: {},
        state: "approval-responded",
        approval,
      } as const;
      const result = await step(replay({ body: fixture("ollama-stream.sse") }).fetch, {
        messages: [
          { role: "user", content: "ping" },
          {
            role: "assistant",
            content: [
              { type: "tool-call", ...call },
              {
                type: "tool-approval-request",
                approvalId: approval.id,
                toolCallId: call.toolCallId,
              },
            ],
          },
          {
            role: "tool",
            content: [{ type: "tool-approval-response", approvalId: approval.id, approved }],
          },
        ],
        initialParts: [pending],
      });
      expect(result.call.outcome).toBe("success");
      expect(result.parts).toMatchObject([
        approved ? { state: "output-available", output: "pong" } : { state: "output-denied" },
        { type: "step-start" },
        { text: "Local answer." },
      ]);
      expect(pending.state).toBe("approval-responded");
    },
  );

  test("a tool error is redacted in the snapshot without losing the model result", async () => {
    const result = await step(replay({ body: toolStream }).fetch, {
      tools: {
        ping: {
          inputSchema: z.object({}),
          execute: async () => {
            throw new Error(KEY);
          },
        },
      },
    });
    expect(result.parts?.at(-1)).toMatchObject({ state: "output-error" });
    expect(result.call.outcome).toBe("success");
    expect(JSON.stringify(result)).not.toContain("UNIQUEkey9f3b2");
  });

  test("aborting an in-flight step suppresses all later snapshots", async () => {
    const controller = new AbortController();
    const provider = replay({ body: fixture("openai-stream.sse") });
    const events = createLlm(config, provider).step({
      system: "s",
      messages: [{ role: "user", content: "q" }],
      tools: {},
      toolApproval: {},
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

test("checkProvider tries exactly one harmless required tool and falls back to auto only on 400", async () => {
  const unsupported = { status: 400, body: '{"error":{"message":"tools not supported"}}' };
  const supported = replay({ body: toolStream });
  expect(await checkProvider(config, supported)).toMatchObject({ ok: true, toolCalls: true });
  expect(supported.requests.map((r) => r.body.tool_choice)).toEqual(["required"]);
  const provider = replay(unsupported, { body: toolStream });
  expect(await checkProvider(config, provider)).toEqual({
    ok: true,
    model: "main-model",
    toolCalls: true,
  });
  expect(provider.requests.map((r) => r.body.tool_choice)).toEqual(["required", "auto"]);
  expect(provider.requests[0]?.body.tools).toMatchObject([
    { type: "function", function: { name: "ping" } },
  ]);
  const noTools = replay(unsupported);
  expect(await checkProvider(config, noTools)).toMatchObject({ ok: true, toolCalls: false });
  expect(noTools.requests).toHaveLength(2);
  const textOnly = replay(unsupported, { body: fixture("ollama-stream.sse") });
  expect(await checkProvider(config, textOnly)).toMatchObject({ ok: true, toolCalls: false });
  const badModel = replay({ status: 400, body: '{"error":{"message":"no such model"}}' });
  expect(await checkProvider(config, badModel)).toMatchObject({
    ok: false,
    error: { kind: "bad-request" },
  });
  const auth = replay({ status: 401, body: errorBody(401) });
  expect(await checkProvider(config, auth)).toMatchObject({ ok: false, error: { kind: "auth" } });
  expect(auth.requests).toHaveLength(1);
});

test("checkProvider reports the model on success and the redacted error on failure", async () => {
  expect(
    await checkProvider(config, { fetch: replay({ body: fixture("ollama-stream.sse") }).fetch }),
  ).toEqual({
    ok: true,
    model: "main-model",
    toolCalls: false,
  });
  const failed = await checkProvider(config, {
    fetch: replay({ status: 401, body: errorBody(401) }).fetch,
  });
  expect(failed).toMatchObject({ ok: false, error: { kind: "auth" } });
  expect(JSON.stringify(failed)).not.toContain("UNIQUEkey9f3b2");
});

test("provider settings are checked at the boundary", () => {
  expect(providerConfigSchema.safeParse(config).success).toBe(true);
  for (const bad of [
    { ...config, baseURL: "ftp://provider.test" },
    { ...config, baseURL: "not a url" },
    { ...config, mainModel: "  " },
    { ...config, kind: "anthropic" },
    { ...config, cheapModel: undefined },
  ]) {
    expect(providerConfigSchema.safeParse(bad).success).toBe(false);
  }
});
