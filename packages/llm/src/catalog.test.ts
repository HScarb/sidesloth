import { describe, expect, test } from "vitest";
import { fixture } from "../test/replay";
import { KEY, model, provider } from "../test/targets";
import {
  deriveEndpoint,
  detect,
  imageSupport,
  listModels,
  type Model,
  modelChoiceSchema,
  type Protocol,
  pdfSupport,
  probeModel,
  providerSettingsSchema,
  resolveTarget,
  testKey,
} from "./index";

type Answer = { status?: number; body: string; type?: string };
type Sent = { url: string; headers: Headers; body: Record<string, unknown> };

/** Answers each request by the first rule whose pattern its URL matches. */
function route(rules: [RegExp | string, Answer | ((sent: Sent) => Answer)][]) {
  const sent: Sent[] = [];
  const fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const request = {
      url,
      headers: new Headers(init.headers),
      body: JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>,
    };
    sent.push(request);
    const rule = rules.find(([pattern]) =>
      typeof pattern === "string" ? url.startsWith(pattern) : pattern.test(url),
    );
    const answer = rule
      ? typeof rule[1] === "function"
        ? rule[1](request)
        : rule[1]
      : { status: 404, body: "{}" };
    const status = answer.status ?? 200;
    const sse = answer.body.startsWith("data:") || answer.body.startsWith("event:");
    return new Response(answer.body, {
      status,
      headers: { "content-type": answer.type ?? (sse ? "text/event-stream" : "application/json") },
    });
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

describe("model lists", () => {
  test("reads magpie, relay and vendor capabilities without confusing missing fields and no", async () => {
    const { fetch } = route([
      [
        "https://provider.test",
        {
          body: JSON.stringify({
            data: [
              {
                id: "gateway/flash",
                display_name: "Flash",
                tool_call: true,
                reasoning: true,
                supported_reasoning_levels: [
                  { effort: "low" },
                  { effort: "high" },
                  { effort: "max" },
                ],
                modalities: { input: ["image/png", "application/pdf", "text"] },
                max_output_tokens: 12000,
              },
              {
                id: "text",
                name: "Text Only",
                tool_call: false,
                input_modalities: ["text"],
                output_modalities: ["image"],
                reasoning: false,
              },
              {
                id: "relay",
                supported_parameters: ["tools", "reasoning"],
                reasoning_levels: ["high", "extra_high", "unknown", "high"],
              },
              { id: "kimi", reasoning: { type: "only" }, supports_images: true },
              {
                id: "broken",
                input_modalities: [null, 7],
                supported_reasoning_levels: [],
                supported_parameters: [],
              },
            ],
          }),
        },
      ],
    ]);
    expect(await listModels(provider(), "chat", { fetch })).toEqual({
      ok: true,
      models: [
        {
          id: "gateway/flash",
          name: "Flash",
          tools: true,
          reasoning: true,
          efforts: ["low", "high", "max"],
          images: true,
          pdf: true,
          maxOutput: 12000,
        },
        { id: "text", name: "Text Only", tools: false, images: false, reasoning: false },
        { id: "relay", tools: true, reasoning: true, efforts: ["high", "xhigh"] },
        { id: "kimi", reasoning: true, alwaysThinks: true, images: true },
        { id: "broken" },
      ],
    });
  });

  test("OpenAI style: data or models, every page, context windows only from the list", async () => {
    const { fetch, sent } = route([
      [
        /after=m2/,
        {
          body: JSON.stringify({ models: [{ id: "m3", context_length: 128000 }], has_more: false }),
        },
      ],
      [
        "https://provider.test/v1/models",
        {
          body: JSON.stringify({
            data: [{ id: "m1" }, { id: "m2" }],
            has_more: true,
            last_id: "m2",
          }),
        },
      ],
    ]);
    const result = await listModels(provider(), "chat", { fetch });
    expect(result).toEqual({
      ok: true,
      models: [{ id: "m1" }, { id: "m2" }, { id: "m3", contextWindow: 128000 }],
    });
    expect(sent).toHaveLength(2);
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  test("Anthropic: limit 1000, after_id pages, the API version header", async () => {
    const { fetch, sent } = route([
      [
        /after_id=claude-b/,
        { body: JSON.stringify({ data: [{ id: "claude-c" }], has_more: false }) },
      ],
      [
        "https://relay.test/v1/models",
        {
          body: JSON.stringify({
            data: [{ id: "claude-a" }, { id: "claude-b" }],
            has_more: true,
            last_id: "claude-b",
          }),
        },
      ],
    ]);
    const p = provider({
      protocol: "anthropic",
      endpoints: { anthropic: "https://relay.test/v1" },
    });
    const result = await listModels(p, "anthropic", { fetch });
    expect(result.ok && result.models.map((m) => m.id)).toEqual([
      "claude-a",
      "claude-b",
      "claude-c",
    ]);
    expect(sent[0]?.url).toBe("https://relay.test/v1/models?limit=1000");
    expect(sent[0]?.headers.get("anthropic-version")).toBe("2023-06-01");
  });

  test("Gemini: prefix removed, only generateContent models, page tokens, Bearer after a 401", async () => {
    const page1 = {
      models: [
        {
          name: "models/gemini-pro",
          supportedGenerationMethods: ["generateContent"],
          inputTokenLimit: 1048576,
          thinking: true,
        },
        { name: "models/text-embedding", supportedGenerationMethods: ["embedContent"] },
        { name: "models/imagen", supportedGenerationMethods: ["predict"] },
      ],
      nextPageToken: "t2",
    };
    const page2 = {
      models: [{ name: "models/gemini-flash", supportedGenerationMethods: ["generateContent"] }],
    };
    const { fetch, sent } = route([
      [/pageToken=t2/, { body: JSON.stringify(page2) }],
      [
        "https://gemini.test/v1beta/models",
        (request) =>
          request.headers.get("authorization")
            ? { body: JSON.stringify(page1) }
            : { status: 401, body: '{"error":{"message":"missing_token"}}' },
      ],
    ]);
    const p = provider({ protocol: "gemini", endpoints: { gemini: "https://gemini.test/v1beta" } });
    const result = await listModels(p, "gemini", { fetch });
    expect(result).toEqual({
      ok: true,
      models: [
        { id: "gemini-pro", contextWindow: 1048576, reasoning: true },
        { id: "gemini-flash" },
      ],
    });
    expect(sent[0]?.headers.get("x-goog-api-key")).toBe(KEY);
    expect(sent[1]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.url).toBe("https://gemini.test/v1beta/models?pageSize=1000");
  });

  test("a refused list is a redacted error", async () => {
    const { fetch } = route([
      ["https://provider.test", { status: 401, body: `{"error":{"message":"bad ${KEY}"}}` }],
    ]);
    const result = await listModels(provider(), "chat", { fetch });
    expect(result).toMatchObject({ ok: false, error: { kind: "auth", status: 401 } });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });
});

describe("endpoints from one URL", () => {
  test.each<[string, Protocol, string]>([
    ["https://api.example.com", "chat", "https://api.example.com/v1"],
    ["https://api.example.com/", "responses", "https://api.example.com/v1"],
    ["https://open.bigmodel.cn/api/paas/v4", "chat", "https://open.bigmodel.cn/api/paas/v4"],
    [
      "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
      "chat",
      "https://ark.cn-beijing.volces.com/api/v3",
    ],
    ["https://relay.example.com/openai", "chat", "https://relay.example.com/openai"],
    ["https://api.deepseek.com/anthropic", "anthropic", "https://api.deepseek.com/anthropic/v1"],
    ["https://api.anthropic.com/v1/messages", "anthropic", "https://api.anthropic.com/v1"],
    ["https://api.example.com/v1", "anthropic", "https://api.example.com/v1"],
    ["https://api.example.com/v1", "gemini", "https://api.example.com/v1beta"],
    [
      "https://generativelanguage.googleapis.com",
      "gemini",
      "https://generativelanguage.googleapis.com/v1beta",
    ],
    [
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
      "gemini",
      "https://generativelanguage.googleapis.com/v1beta",
    ],
  ])("%s as %s", (url, protocol, expected) => {
    expect(deriveEndpoint(url, protocol)).toBe(expected);
  });

  test("each protocol picks a probe model made for it", () => {
    const ids = [
      "text-embedding-3",
      "claude-sonnet",
      "vendor/gpt-5",
      "gemini-pro",
      "qwen-max",
      "o3-mini",
    ];
    expect(probeModel(ids, "anthropic")).toBe("claude-sonnet");
    expect(probeModel(ids, "responses")).toBe("vendor/gpt-5");
    expect(probeModel(ids, "gemini")).toBe("gemini-pro");
    expect(probeModel(ids, "chat")).toBe("vendor/gpt-5");
    expect(probeModel(["claude-x"], "chat")).toBe("claude-x");
    expect(probeModel(["whisper-1", "tts-1"], "chat")).toBeNull();
  });
});

const ok: Answer = { body: fixture("openai-stream.sse") };

describe("detecting protocols", () => {
  test("each protocol is asked with its own streamed request and its own model", async () => {
    const { fetch, sent } = route([
      ["https://relay.test/v1/chat/completions", ok],
      ["https://relay.test/v1/responses", { body: fixture("responses-stream.sse") }],
      ["https://relay.test/v1/messages", { body: fixture("anthropic-stream.sse") }],
      [
        "https://relay.test/v1beta/models",
        { status: 404, body: '{"error":{"message":"not found"}}' },
      ],
    ]);
    const results = await detect({
      provider: provider({ endpoints: {}, models: [] }),
      url: "https://relay.test",
      candidates: ["claude-sonnet", "gpt-5", "qwen-max"],
      fetch,
    });
    expect(results).toEqual([
      expect.objectContaining({
        protocol: "chat",
        endpoint: "https://relay.test/v1",
        model: "gpt-5",
        ms: expect.any(Number),
      }),
      expect.objectContaining({ protocol: "responses", model: "gpt-5", ms: expect.any(Number) }),
      expect.objectContaining({
        protocol: "anthropic",
        endpoint: "https://relay.test/v1",
        model: "claude-sonnet",
      }),
      expect.objectContaining({
        protocol: "gemini",
        endpoint: "https://relay.test/v1beta",
        error: expect.objectContaining({ status: 404 }),
      }),
    ]);
    expect(results[2]).not.toHaveProperty("error");
    const chat = sent.find((s) => s.url.endsWith("/chat/completions"));
    expect(chat?.body).toMatchObject({ stream: true, max_tokens: 16, model: "gpt-5" });
  });

  test("a versionless base that answers 404 or a web page is asked again under /v1", async () => {
    const page: Answer = { body: "<!doctype html><title>Relay</title>", type: "text/html" };
    const { fetch } = route([
      ["https://relay.test/openai/v1/chat/completions", ok],
      ["https://relay.test/openai/chat/completions", page],
      ["https://relay.test/openai/v1/responses", { status: 404, body: "{}" }],
      ["https://relay.test/openai/responses", { status: 404, body: "{}" }],
    ]);
    const results = await detect({
      provider: provider({ endpoints: {}, models: [] }),
      url: "https://relay.test/openai",
      model: "gpt-5",
      candidates: [],
      fetch,
    });
    expect(results[0]).toMatchObject({
      protocol: "chat",
      endpoint: "https://relay.test/openai/v1",
    });
    expect(results[0]).not.toHaveProperty("error");
    // Both refused: the URL as typed is kept, with its own error.
    expect(results[1]).toMatchObject({
      protocol: "responses",
      endpoint: "https://relay.test/openai",
    });
    expect(results[1]?.error).toMatchObject({ status: 404 });
  });

  test("with no model anywhere, the list is asked for one; with none listed, the user is asked", async () => {
    const listed = route([
      ["https://relay.test/v1/models", { body: JSON.stringify({ data: [{ id: "qwen-max" }] }) }],
      ["https://relay.test/v1/chat/completions", ok],
    ]);
    const found = await detect({
      provider: provider({ endpoints: {}, models: [] }),
      url: "https://relay.test/v1",
      candidates: [],
      fetch: listed.fetch,
    });
    expect(found[0]).toMatchObject({ protocol: "chat", model: "qwen-max" });
    const empty = route([]);
    const none = await detect({
      provider: provider({ endpoints: {}, models: [] }),
      url: "https://relay.test/v1",
      candidates: [],
      fetch: empty.fetch,
    });
    expect(none.every((d) => d.model === null && d.error === null)).toBe(true);
  });
});

test("testing one key lists models with that key alone, or asks the default protocol", async () => {
  const p = provider({
    keys: [
      { id: "a", label: "", key: "sk-aaaaaaaa", enabled: true },
      { id: "b", label: "", key: "sk-bbbbbbbb", enabled: false },
    ],
  });
  const listing = route([["https://provider.test/v1/models", { body: '{"data":[]}' }]]);
  expect(await testKey(p, p.keys[1] as never, { fetch: listing.fetch })).toMatchObject({
    ok: true,
  });
  expect(listing.sent[0]?.headers.get("authorization")).toBe("Bearer sk-bbbbbbbb");
  const noList = route([["https://provider.test/v1/chat/completions", ok]]);
  expect(await testKey(p, p.keys[0] as never, { fetch: noList.fetch })).toMatchObject({ ok: true });
  expect(noList.sent.at(-1)?.body).toMatchObject({ model: "main-model" });
});

describe("stored settings", () => {
  const valid = { version: 2, providers: [provider()] };
  test("the default protocol needs an endpoint; extra body must be a JSON object", () => {
    expect(providerSettingsSchema.safeParse(valid).success).toBe(true);
    const bad = (over: object) =>
      providerSettingsSchema.safeParse({ version: 2, providers: [provider(over)] }).success;
    expect(bad({ protocol: "anthropic" })).toBe(false);
    expect(bad({ endpoints: { chat: "ftp://x.test" } })).toBe(false);
    expect(bad({ models: [model("m", { extraBody: "[1]" })] })).toBe(false);
    expect(bad({ models: [model("m", { extraBody: "{oops" })] })).toBe(false);
    expect(bad({ models: [model("m"), model("m")] })).toBe(false);
    expect(bad({ models: [model("m", { extraBody: '{"think":false}' })] })).toBe(true);
  });

  test("a selection that is missing, disabled or not enabled resolves to no model", () => {
    const p = provider({
      models: [model("vendor/model-a"), { ...model("off"), enabled: false } as Model],
    });
    const settings = { version: 2 as const, providers: [p] };
    const choice = (m: string) =>
      modelChoiceSchema.parse({
        selected: { provider: p.id, model: m },
        effort: { [`${p.id}/vendor/model-a`]: "high" },
      });
    expect(resolveTarget(settings, choice("vendor/model-a"))).toMatchObject({
      model: { id: "vendor/model-a" },
      protocol: "chat",
      effort: "high",
    });
    expect(resolveTarget(settings, choice("off"))).toBeNull();
    expect(resolveTarget(settings, choice("gone"))).toBeNull();
    expect(
      resolveTarget(
        { version: 2, providers: [{ ...p, enabled: false }] },
        choice("vendor/model-a"),
      ),
    ).toBeNull();
    const noReasoning = { ...p, models: [model("vendor/model-a", { reasoning: "no" })] };
    expect(
      resolveTarget({ version: 2, providers: [noReasoning] }, choice("vendor/model-a"))?.effort,
    ).toBeNull();
  });
});

describe("what a model can read", () => {
  test("comes from the list's own input modalities; a list without them says nothing", async () => {
    const { fetch } = route([
      [
        "https://provider.test/v1/models",
        {
          body: JSON.stringify({
            data: [
              { id: "all", architecture: { input_modalities: ["text", "image", "file"] } },
              { id: "text", architecture: { input_modalities: ["text"] } },
              { id: "plain" },
              { id: "odd", architecture: { input_modalities: "image" } },
            ],
          }),
        },
      ],
    ]);
    expect(await listModels(provider(), "chat", { fetch })).toEqual({
      ok: true,
      models: [
        { id: "all", images: true, pdf: true },
        // A relay may read a PDF for a model that cannot, so only its presence counts.
        { id: "text", images: false },
        { id: "plain" },
        { id: "odd" },
      ],
    });
  });

  test("the reader's setting wins over the list; settings saved before it existed still load", () => {
    const listed = { ...model("m"), info: { images: false, pdf: true } };
    expect([imageSupport(listed), pdfSupport(listed)]).toEqual([false, true]);
    const set = { ...listed, prefs: { ...listed.prefs, images: "yes", pdf: "no" } } as Model;
    expect([imageSupport(set), pdfSupport(set)]).toEqual([true, false]);
    expect(imageSupport(model("m"))).toBeUndefined();

    const { images: _, pdf: __, ...prefs } = model("m").prefs;
    const old = {
      version: 2,
      providers: [provider({ models: [{ ...model("m"), prefs } as Model] })],
    };
    expect(providerSettingsSchema.parse(old).providers[0]?.models[0]?.prefs).toMatchObject({
      images: "auto",
      pdf: "auto",
    });
  });
});
