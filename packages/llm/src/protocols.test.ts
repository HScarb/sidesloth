import { describe, expect, test } from "vitest";
import * as z from "zod/mini";
import { fixture, replay } from "../test/replay";
import { KEY, model, target } from "../test/targets";
import { createLlm, testModel } from "./index";
import type { Protocol, Target } from "./settings";
import type { LlmEvent, StepEvent, StepRequest, StreamRequest } from "./types";

async function ask(t: Target, fetch: typeof globalThis.fetch, over: Partial<StreamRequest> = {}) {
  const events: LlmEvent[] = [];
  for await (const event of createLlm(t, { fetch }).stream({
    system: "system prompt",
    messages: [{ role: "user", content: "question" }],
    maxOutputTokens: 1500,
    signal: new AbortController().signal,
    ...over,
  }))
    events.push(event);
  const end = events.at(-1);
  if (end?.type !== "end") throw new Error("no end");
  return {
    text: events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join(""),
    reasoning: events.flatMap((event) => (event.type === "reasoning" ? [event.text] : [])).join(""),
    call: end.call,
  };
}

async function step(t: Target, fetch: typeof globalThis.fetch, over: Partial<StepRequest> = {}) {
  const events: StepEvent[] = [];
  for await (const event of createLlm(t, { fetch }).step({
    system: "system prompt",
    messages: [{ role: "user", content: "question" }],
    tools: { ping: { inputSchema: z.object({}) } },
    signal: new AbortController().signal,
    ...over,
  }))
    events.push(event);
  const end = events.at(-1);
  if (end?.type !== "end") throw new Error("no end");
  const parts = events.flatMap((e) => (e.type === "parts" ? [e.parts] : [])).at(-1) ?? [];
  return { parts, call: end.call };
}

const headersOf = (init: RequestInit) => new Headers(init.headers);

const TEXT: Record<Protocol, string> = {
  chat: "openai-stream.sse",
  responses: "responses-stream.sse",
  anthropic: "anthropic-stream.sse",
  gemini: "gemini-stream.sse",
};
const URLS: Record<Protocol, string> = {
  chat: "https://provider.test/v1/chat/completions",
  responses: "https://provider.test/v1/responses",
  anthropic: "https://relay.test/v1/messages",
  gemini: "https://gemini.test/v1beta/models/main-model:streamGenerateContent?alt=sse",
};

describe.each(["chat", "responses", "anthropic", "gemini"] as const)("%s", (protocol) => {
  test("answers a question with text, usage and the cache hit", async () => {
    const replayed = replay({ body: fixture(TEXT[protocol]) });
    const { text, call } = await ask(target({ protocol }), replayed.fetch);
    expect(text).toBe("The page explains fetch [1].");
    expect(call).toMatchObject({ outcome: "success", finish: "stop", error: null });
    expect(call.usage.cachedInputTokens).toBe(1024);
    expect(call.usage.outputTokens).toBe(9);
    expect(replayed.requests).toHaveLength(1);
    expect(replayed.requests[0]?.url).toBe(URLS[protocol]);
  });

  test("an empty key list sends no auth header at all", async () => {
    const replayed = replay({ body: fixture(TEXT[protocol]) });
    await ask(target({ protocol, provider: { keys: [] } }), replayed.fetch);
    const headers = headersOf(replayed.requests[0]?.init ?? {});
    for (const name of ["authorization", "x-api-key", "x-goog-api-key"])
      expect(headers.has(name)).toBe(false);
  });
});

describe("one tool step per protocol", () => {
  const TOOL: Record<Protocol, string> = {
    chat: "deepseek-reasoning-tool.sse",
    responses: "responses-tool.sse",
    anthropic: "anthropic-thinking-tool.sse",
    gemini: "gemini-tool.sse",
  };
  test.each(["chat", "responses", "anthropic", "gemini"] as const)("%s", async (protocol) => {
    const { parts, call } = await step(
      target({ protocol }),
      replay({ body: fixture(TOOL[protocol]) }).fetch,
    );
    expect(call).toMatchObject({ outcome: "success" });
    expect(parts).toContainEqual(
      expect.objectContaining({ type: "tool-ping", state: "input-available", input: {} }),
    );
  });
});

describe("an image and a PDF go inside the request, in each protocol's own form", () => {
  const FORMS: Record<Protocol, unknown[]> = {
    chat: [
      { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw==" } },
      {
        type: "file",
        file: { filename: "paper.pdf", file_data: "data:application/pdf;base64,JVBERg==" },
      },
    ],
    responses: [
      { type: "input_image", image_url: "data:image/png;base64,iVBORw==" },
      {
        type: "input_file",
        filename: "paper.pdf",
        file_data: "data:application/pdf;base64,JVBERg==",
      },
    ],
    anthropic: [
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw==" } },
      {
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: "JVBERg==" },
      },
    ],
    gemini: [
      { inlineData: { mimeType: "image/png", data: "iVBORw==" } },
      { inlineData: { mimeType: "application/pdf", data: "JVBERg==" } },
    ],
  };
  const filePart = (mediaType: string, filename: string, data: string) => ({
    type: "file" as const,
    mediaType,
    filename,
    data: { type: "data" as const, data },
  });
  const content = [
    { type: "text" as const, text: "before" },
    filePart("image/png", "chart.png", "iVBORw=="),
    filePart("application/pdf", "paper.pdf", "JVBERg=="),
    { type: "text" as const, text: "What is this?" },
  ];
  test.each(["chat", "responses", "anthropic", "gemini"] as const)("%s", async (protocol) => {
    const answered = replay({ body: fixture(TEXT[protocol]) });
    const messages = [{ role: "user" as const, content }];
    await ask(target({ protocol }), answered.fetch, { messages });
    const stepped = replay({ body: fixture(TEXT[protocol]) });
    await step(target({ protocol }), stepped.fetch, { messages });
    for (const { body } of [...answered.requests, ...stepped.requests]) {
      const turn = (
        (body.messages ?? body.input ?? body.contents) as {
          role: string;
          [part: string]: unknown;
        }[]
      )
        .filter((message) => message.role === "user")
        .at(-1);
      const parts = (turn?.content ?? turn?.parts) as unknown[];
      expect(parts).toHaveLength(4);
      expect(parts.slice(1, 3)).toMatchObject(FORMS[protocol]);
      expect(JSON.stringify(parts[0])).toContain("before");
      expect(JSON.stringify(parts[3])).toContain("What is this?");
    }
  });
});

describe("auth headers", () => {
  test("Anthropic's own API gets x-api-key alone; a relay also gets a Bearer", async () => {
    const official = replay({ body: fixture("anthropic-stream.sse") });
    await ask(
      target({
        protocol: "anthropic",
        provider: { endpoints: { anthropic: "https://api.anthropic.com/v1" } },
      }),
      official.fetch,
    );
    const own = headersOf(official.requests[0]?.init ?? {});
    expect(own.get("x-api-key")).toBe(KEY);
    expect(own.has("authorization")).toBe(false);
    expect(own.get("anthropic-version")).toBe("2023-06-01");
    const relay = replay({ body: fixture("anthropic-stream.sse") });
    await ask(target({ protocol: "anthropic" }), relay.fetch);
    const both = headersOf(relay.requests[0]?.init ?? {});
    expect(both.get("x-api-key")).toBe(KEY);
    expect(both.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  test("Gemini uses x-goog-api-key, OpenAI's two a Bearer token", async () => {
    const gemini = replay({ body: fixture("gemini-stream.sse") });
    await ask(target({ protocol: "gemini" }), gemini.fetch);
    expect(headersOf(gemini.requests[0]?.init ?? {}).get("x-goog-api-key")).toBe(KEY);
    expect(headersOf(gemini.requests[0]?.init ?? {}).has("authorization")).toBe(false);
    const responses = replay({ body: fixture("responses-stream.sse") });
    await ask(target({ protocol: "responses" }), responses.fetch);
    expect(headersOf(responses.requests[0]?.init ?? {}).get("authorization")).toBe(`Bearer ${KEY}`);
  });
});

describe("request options", () => {
  test("Responses never lets the provider store the answer", async () => {
    const replayed = replay({ body: fixture("responses-stream.sse") });
    await ask(target({ protocol: "responses" }), replayed.fetch);
    expect(replayed.requests[0]?.body).toMatchObject({ store: false });
  });

  test("Anthropic asks for prompt caching on every request", async () => {
    const replayed = replay({ body: fixture("anthropic-stream.sse") });
    await ask(target({ protocol: "anthropic" }), replayed.fetch);
    expect(replayed.requests[0]?.body).toMatchObject({ cache_control: { type: "ephemeral" } });
  });

  test("temperature and top P are sent only when set", async () => {
    const unset = replay({ body: fixture("openai-stream.sse") });
    await ask(target(), unset.fetch);
    expect(unset.requests[0]?.body).not.toHaveProperty("temperature");
    expect(unset.requests[0]?.body).not.toHaveProperty("top_p");
    const set = replay({ body: fixture("openai-stream.sse") });
    await ask(target({ model: model("main-model", { temperature: 0.3, topP: 0.9 }) }), set.fetch);
    expect(set.requests[0]?.body).toMatchObject({ temperature: 0.3, top_p: 0.9 });
  });
});

describe("reasoning effort and output limits", () => {
  const sent = async (t: Target, over: Partial<StreamRequest> = {}) => {
    const replayed = replay({ body: fixture(TEXT[t.protocol]) });
    await ask(t, replayed.fetch, over);
    return replayed.requests[0]?.body ?? {};
  };

  test("an answer the reader sees carries the effort and drops the limit where reasoning counts in it", async () => {
    const body = await sent(target({ effort: "high" }), { reasoning: true });
    expect(body.reasoning_effort).toBe("high");
    expect(body).not.toHaveProperty("max_tokens");
    const responses = await sent(target({ protocol: "responses", effort: "low" }), {
      reasoning: true,
    });
    expect(responses).toMatchObject({ reasoning: { effort: "low" } });
    expect(responses).not.toHaveProperty("max_output_tokens");
  });

  test("other calls send no effort", async () => {
    expect(await sent(target({ effort: "high" }))).not.toHaveProperty("reasoning_effort");
  });

  test("only a model known not to reason gets the limit: others may think unasked", async () => {
    for (const reasoning of [true, false]) {
      expect(await sent(target(), { reasoning })).not.toHaveProperty("max_tokens");
      const plain = target({ model: model("main-model", { reasoning: "no" }) });
      expect((await sent(plain, { reasoning })).max_tokens).toBe(1500);
    }
  });

  test("DeepSeek models think by default, so calls without reasoning switch it off", async () => {
    const flash = (prefs = {}) => model("deepseek-v4-flash", prefs);
    const off = { thinking: { type: "disabled" } };
    expect(await sent(target({ model: flash() }))).toMatchObject(off);
    expect(await sent(target({ model: flash(), protocol: "anthropic" }))).toMatchObject(off);
    expect(await sent(target({ model: flash() }), { reasoning: true })).not.toHaveProperty(
      "thinking",
    );
    expect(await sent(target())).not.toHaveProperty("thinking");
    const own = flash({ extraBody: '{"thinking":{"type":"enabled"}}' });
    expect(await sent(target({ model: own }))).toMatchObject({ thinking: { type: "enabled" } });
  });

  test.each(["chat", "responses", "anthropic"] as const)(
    "%s: DeepSeek Flash default, off and each explicit level stay distinct on the wire",
    async (protocol) => {
      for (const id of ["deepseek-flash", "relay/deepseek/DeepSeek-V4.1-Flash-1214"]) {
        const t = target({ protocol, model: model(id) });
        if (id === "deepseek-flash") {
          t.provider.endpoints[protocol] =
            protocol === "anthropic"
              ? "https://api.deepseek.com/anthropic/v1"
              : "https://api.deepseek.com/v1";
        }
        for (const effort of [null, "none", "low", "high", "max"] as const) {
          const body = await sent({ ...t, effort }, { reasoning: true });
          expect(body.model).toBe(id);
          const level = effort && effort !== "none" ? effort : undefined;
          expect(body.reasoning_effort).toBe(protocol === "chat" ? level : undefined);
          if (protocol === "responses" && effort) expect(body.reasoning).toMatchObject({ effort });
          else expect(body.reasoning).toBeUndefined();
          expect(body.output_config).toEqual(
            protocol === "anthropic" && level ? { effort } : undefined,
          );
          expect(body.thinking).toEqual(
            protocol === "responses" || !effort
              ? undefined
              : { type: level ? "enabled" : "disabled" },
          );
        }
      }
    },
  );

  test.each([
    ["chat", "deepseek-reasoning-tool.sse"],
    ["anthropic", "anthropic-thinking-tool.sse"],
    ["responses", "responses-tool.sse"],
  ] as const)("%s: DeepSeek probes turn thinking off", async (protocol, file) => {
    const t = target({ protocol, model: model("deepseek-flash"), effort: "max" });
    const provider = replay({ body: fixture(file) });
    expect(await testModel(t, provider)).toMatchObject({ ok: true, toolCalls: true });
    expect(provider.requests).toHaveLength(1);
    const body = provider.requests[0]?.body;
    expect(body).toMatchObject(
      protocol === "responses"
        ? { reasoning: { effort: "none" }, max_output_tokens: 16 }
        : { thinking: { type: "disabled" }, max_tokens: 16 },
    );
  });

  test("a Gemini tool probe recognizes a completed ping and sends no thinking level", async () => {
    const provider = replay({ body: fixture("gemini-tool.sse") });
    const t = target({
      protocol: "gemini",
      model: model("gemini-3-flash-preview"),
      effort: "high",
    });
    expect(await testModel(t, provider)).toMatchObject({ ok: true, toolCalls: true });
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]?.body.generationConfig).toMatchObject({ maxOutputTokens: 16 });
    expect(provider.requests[0]?.body.generationConfig).not.toHaveProperty("thinkingConfig");
  });

  test("effort survives relay IDs, and off is not a substitute for default", async () => {
    const body = (protocol: Protocol, id: string, effort: Target["effort"]) =>
      sent(target({ protocol, model: model(id), effort }), { reasoning: true });
    expect(await body("chat", "openai/gpt-5.4", "none")).toMatchObject({
      reasoning_effort: "none",
    });
    expect(await body("responses", "openai/gpt-5.4", "xhigh")).toMatchObject({
      reasoning: { effort: "xhigh" },
      store: false,
    });
    expect(await body("anthropic", "anthropic/claude-opus-4-6", "max")).toMatchObject({
      thinking: { type: "adaptive" },
      output_config: { effort: "max" },
    });
    expect(await body("gemini", "google/gemini-3-flash-preview", "minimal")).toMatchObject({
      generationConfig: { thinkingConfig: { thinkingLevel: "minimal" } },
    });
    expect(await body("gemini", "gemini-2.5-flash", "none")).toMatchObject({
      generationConfig: { thinkingConfig: { thinkingBudget: 0 } },
    });
  });

  test("Anthropic keeps the limit: the SDK adds the thinking budget on top", async () => {
    const body = await sent(target({ protocol: "anthropic", effort: "medium" }), {
      reasoning: true,
    });
    expect(body).toMatchObject({ thinking: { type: "enabled" } });
    const thinking = body.thinking as { budget_tokens: number };
    expect(body.max_tokens).toBe(1500 + thinking.budget_tokens);
  });

  test("the model's own output cap always wins when smaller", async () => {
    const capped = target({ effort: "high", model: model("main-model", { maxOutput: 800 }) });
    expect((await sent(capped, { reasoning: true })).max_tokens).toBe(800);
    expect((await sent(capped)).max_tokens).toBe(800);
  });
});

test.each([
  ["chat", "deepseek-reasoning-tool.sse"],
  ["anthropic", "anthropic-thinking-tool.sse"],
] as const)("%s reasoning is opt-in and does not count as first text", async (protocol, file) => {
  const model = target({ protocol });
  const body = fixture(file);
  const answer = await ask(model, replay({ body }).fetch, { reasoning: true });
  expect(answer.reasoning).toBe("I should call ping first.");
  expect(answer.text).toBe("");
  expect(answer.call.firstTokenMs).toBeNull();
  expect((await ask(model, replay({ body }).fetch)).reasoning).toBe("");
});

describe("provider state goes back to the same model", () => {
  test("Anthropic: the thinking block and its signature are kept and sent back", async () => {
    const t = target({ protocol: "anthropic", effort: "low" });
    const first = await step(t, replay({ body: fixture("anthropic-thinking-tool.sse") }).fetch);
    const reasoning = first.parts.find((p) => p.type === "reasoning");
    expect(reasoning).toMatchObject({
      text: "I should call ping first.",
      providerMetadata: { anthropic: { signature: "EqQBCgIYAhIM-sig-anthropic-1" } },
    });
    const second = replay({ body: fixture("anthropic-stream.sse") });
    await step(t, second.fetch, {
      messages: [
        { role: "user", content: "question" },
        {
          role: "assistant",
          content: [
            {
              type: "reasoning",
              text: "I should call ping first.",
              providerOptions: { anthropic: { signature: "EqQBCgIYAhIM-sig-anthropic-1" } },
            },
            { type: "tool-call", toolCallId: "toolu_01", toolName: "ping", input: {} },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "toolu_01",
              toolName: "ping",
              output: { type: "text", value: "pong" },
            },
          ],
        },
      ],
    });
    const assistant = (
      (second.requests[0]?.body.messages ?? []) as { role: string; content: unknown[] }[]
    )[1];
    expect(assistant?.content[0]).toEqual({
      type: "thinking",
      thinking: "I should call ping first.",
      signature: "EqQBCgIYAhIM-sig-anthropic-1",
    });
  });

  test("DeepSeek: reasoning_content goes back with the tool call", async () => {
    const t = target({ effort: "high" });
    const first = await step(t, replay({ body: fixture("deepseek-reasoning-tool.sse") }).fetch);
    expect(first.parts.find((p) => p.type === "reasoning")).toMatchObject({
      text: "I should call ping first.",
    });
    const second = replay({ body: fixture("openai-stream.sse") });
    await step(t, second.fetch, {
      messages: [
        { role: "user", content: "question" },
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "I should call ping first." },
            { type: "tool-call", toolCallId: "call_ds1", toolName: "ping", input: {} },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call_ds1",
              toolName: "ping",
              output: { type: "text", value: "pong" },
            },
          ],
        },
      ],
    });
    const messages = second.requests[0]?.body.messages as Record<string, unknown>[];
    expect(messages.find((m) => m.role === "assistant")).toMatchObject({
      reasoning_content: "I should call ping first.",
    });
  });

  test("DeepSeek: a tool call whose reasoning is gone carries an empty one, other models none", async () => {
    const messages = [
      { role: "user" as const, content: "hi" },
      {
        role: "assistant" as const,
        content: [{ type: "tool-call" as const, toolCallId: "c", toolName: "ping", input: {} }],
      },
      {
        role: "tool" as const,
        content: [
          {
            type: "tool-result" as const,
            toolCallId: "c",
            toolName: "ping",
            output: { type: "text" as const, value: "pong" },
          },
        ],
      },
      { role: "assistant" as const, content: "pong it is" },
      { role: "user" as const, content: "again" },
    ];
    const sentBy = async (id: string) => {
      const replayed = replay({ body: fixture("deepseek-stream.sse") });
      const llm = createLlm(target({ model: model(id) }), { fetch: replayed.fetch });
      const signal = new AbortController().signal;
      const step = llm.step({ system: "s", messages, tools: {}, signal });
      for await (const _ of step);
      return replayed.requests[0]?.body.messages as Record<string, unknown>[];
    };
    const sent = await sentBy("deepseek-v4.1-flash");
    expect(sent.map((m) => m.reasoning_content)).toEqual([
      undefined,
      undefined,
      "",
      undefined,
      undefined,
      undefined,
    ]);
    for (const message of await sentBy("gpt-5"))
      expect(message).not.toHaveProperty("reasoning_content");
  });

  test("Gemini: the thought signature rides on the tool call's metadata", async () => {
    const first = await step(
      target({ protocol: "gemini" }),
      replay({ body: fixture("gemini-tool.sse") }).fetch,
    );
    expect(first.parts.find((p) => p.type === "tool-ping")).toMatchObject({
      callProviderMetadata: { google: { thoughtSignature: "CiQBsig-gemini-1" } },
    });
  });
});
