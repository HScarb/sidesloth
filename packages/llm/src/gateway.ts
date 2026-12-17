// The model gateway: AI SDK streamText over an openai-compatible provider,
// loaded on the first stream so the side panel's cold start never pays for it.
// Every call ends with one CallRecord, including failures and cancellations.
import { toLlmError } from "./errors";
import type {
  CallRecord,
  Llm,
  LlmError,
  LlmEvent,
  ProviderConfig,
  StreamRequest,
  Usage,
} from "./types";

type LoadedSdk = {
  streamText: typeof import("ai").streamText;
  createOpenAICompatible: typeof import("@ai-sdk/openai-compatible").createOpenAICompatible;
};

let sdk: Promise<LoadedSdk> | null = null;
function loadSdk(): Promise<LoadedSdk> {
  sdk ??= Promise.all([import("ai"), import("@ai-sdk/openai-compatible")]).then(
    ([ai, provider]) => ({
      streamText: ai.streamText,
      createOpenAICompatible: provider.createOpenAICompatible,
    }),
  );
  return sdk;
}

const NO_USAGE: Usage = { inputTokens: null, outputTokens: null, cachedInputTokens: null };

type SdkUsage = {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  raw?: unknown;
};

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * Cached input tokens come from the provider's raw usage: the SDK reports 0
 * when a provider says nothing, which would read as "no cache hit". OpenAI
 * and Ollama put them in prompt_tokens_details.cached_tokens, DeepSeek in
 * prompt_cache_hit_tokens.
 */
function cachedOf(raw: unknown): number | null {
  if (!raw || typeof raw !== "object") return null;
  const usage = raw as {
    prompt_tokens_details?: { cached_tokens?: unknown };
    prompt_cache_hit_tokens?: unknown;
  };
  return count(usage.prompt_tokens_details?.cached_tokens) ?? count(usage.prompt_cache_hit_tokens);
}

function usageOf(usage: SdkUsage | undefined): Usage {
  if (!usage) return NO_USAGE;
  return {
    inputTokens: count(usage.inputTokens),
    outputTokens: count(usage.outputTokens),
    cachedInputTokens: cachedOf(usage.raw),
  };
}

function finishOf(reason: string | undefined): CallRecord["finish"] {
  if (reason === "stop") return "stop";
  if (reason === "length") return "length";
  return reason ? "other" : null;
}

export function createLlm(config: ProviderConfig, opts: { fetch: typeof fetch }): Llm {
  return {
    async *stream(req: StreamRequest): AsyncIterable<LlmEvent> {
      const model =
        req.tier === "cheap" && config.cheapModel ? config.cheapModel : config.mainModel;
      const started = performance.now();
      let firstTokenMs: number | null = null;
      let finish: string | undefined;
      let usage: Usage = NO_USAGE;
      let failure: unknown = null;
      let aborted = req.signal.aborted;

      if (!aborted) {
        try {
          const { streamText, createOpenAICompatible } = await loadSdk();
          const provider = createOpenAICompatible({
            name: "openai-compatible",
            baseURL: config.baseURL,
            apiKey: config.apiKey || undefined,
            includeUsage: true,
            fetch: opts.fetch,
          });
          // Always a provider instance, never a model id string: a string
          // would route through the AI SDK's hosted gateway.
          const result = streamText({
            model: provider.chatModel(model),
            system: req.system,
            messages: req.messages.map((message) => ({ ...message })),
            maxOutputTokens: req.maxOutputTokens,
            maxRetries: 1,
            abortSignal: req.signal,
            onError: ({ error }) => {
              failure ??= error;
            },
          });
          for await (const part of result.fullStream) {
            if (req.signal.aborted) {
              aborted = true;
              break;
            }
            if (part.type === "text-delta") {
              if (!part.text) continue;
              firstTokenMs ??= performance.now() - started;
              yield { type: "text", text: part.text };
            } else if (part.type === "finish") {
              finish = part.finishReason;
              usage = usageOf(part.totalUsage);
            } else if (part.type === "finish-step") {
              usage = usageOf(part.usage);
            } else if (part.type === "error") {
              failure ??= part.error;
            } else if (part.type === "abort") {
              aborted = true;
            }
          }
        } catch (error) {
          failure ??= error;
        }
      }
      aborted ||= req.signal.aborted;
      const error: LlmError | null =
        aborted || !failure ? null : toLlmError(failure, config.apiKey);
      const call: CallRecord = {
        model,
        tier: req.tier,
        outcome: aborted ? "cancelled" : error ? "failed" : "success",
        finish: aborted || error ? null : finishOf(finish),
        usage,
        firstTokenMs,
        totalMs: performance.now() - started,
        error,
      };
      yield { type: "end", call };
    },
  };
}

/** The settings page's "test connection": one very short request. */
export async function checkProvider(
  config: ProviderConfig,
  opts: { fetch: typeof fetch; signal?: AbortSignal },
): Promise<{ ok: true; model: string } | { ok: false; error: LlmError }> {
  const llm = createLlm(config, opts);
  const signal = opts.signal ?? new AbortController().signal;
  for await (const event of llm.stream({
    tier: "main",
    system: "Reply with the single word: ok",
    messages: [{ role: "user", content: "ping" }],
    maxOutputTokens: 16,
    signal,
  })) {
    if (event.type !== "end") continue;
    const { call } = event;
    if (call.outcome === "success") return { ok: true, model: call.model };
    return {
      ok: false,
      error: call.error ?? {
        kind: "unknown",
        status: null,
        retryAfterMs: null,
        message: "cancelled",
      },
    };
  }
  return {
    ok: false,
    error: { kind: "unknown", status: null, retryAfterMs: null, message: "no result" },
  };
}
