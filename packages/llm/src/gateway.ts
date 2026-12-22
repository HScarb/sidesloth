// AI SDK is loaded on demand so the side panel's cold start never pays for it.
// Only the language model classes are imported from the provider packages:
// their factories pull in every tool and model kind (see the plan's §5).
import type { LanguageModel, ModelMessage } from "ai";
import * as z from "zod/mini";
import { toLlmError } from "./errors";
import { secretsOf, shapeFetch } from "./request";
import { type Protocol, parseExtraBody, reasoningSupport, type Target } from "./settings";
import type {
  CallRecord,
  Llm,
  LlmError,
  LlmEvent,
  StepEvent,
  StepRequest,
  StreamRequest,
  Usage,
} from "./types";

async function loadSdk() {
  const [ai, compatible, openai, anthropic, google] = await Promise.all([
    import("ai"),
    import("@ai-sdk/openai-compatible"),
    import("@ai-sdk/openai/internal"),
    import("@ai-sdk/anthropic/internal"),
    import("@ai-sdk/google/internal"),
  ]);
  return { ai, compatible, openai, anthropic, google };
}
type Sdk = Awaited<ReturnType<typeof loadSdk>>;

export const endpointOf = (target: Pick<Target, "provider" | "protocol">) =>
  (target.provider.endpoints[target.protocol] ?? "").replace(/\/+$/, "");

/** The auth headers come from the shaped fetch; the SDK is given none. */
function languageModel(sdk: Sdk, target: Target, fetch: typeof globalThis.fetch): LanguageModel {
  const baseURL = endpointOf(target);
  const id = target.model.id;
  const none = () => ({});
  switch (target.protocol) {
    case "responses":
      return new sdk.openai.OpenAIResponsesLanguageModel(id, {
        provider: "openai.responses",
        url: ({ path }) => `${baseURL}${path}`,
        headers: none,
        fetch,
        fileIdPrefixes: ["file-"],
      });
    case "anthropic":
      return new sdk.anthropic.AnthropicMessagesLanguageModel(id, {
        provider: "anthropic.messages",
        baseURL,
        headers: () => ({ "anthropic-version": "2023-06-01" }),
        fetch,
        supportedUrls: none,
      });
    case "gemini":
      return new sdk.google.GoogleLanguageModel(id, {
        provider: "google.generative-ai",
        baseURL,
        headers: none,
        fetch,
        generateId: sdk.ai.generateId,
        supportedUrls: none,
      });
    default:
      // A string model id would route through the AI SDK's hosted gateway.
      return sdk.compatible
        .createOpenAICompatible({ name: "openai-compatible", baseURL, includeUsage: true, fetch })
        .chatModel(id);
  }
}

function providerOptions(target: Target): Record<string, Record<string, never>> | undefined {
  switch (target.protocol) {
    case "responses": {
      // The SDK only lets models it recognizes reason; the user's setting says otherwise.
      const forceReasoning = reasoningSupport(target.model) ?? (target.effort ? true : undefined);
      // OpenAI keeps answers on its servers by default; the privacy promise says it must not.
      return {
        openai: { store: false, ...(forceReasoning !== undefined && { forceReasoning }) },
      } as never;
    }
    case "anthropic":
      // Request-level caching puts the breakpoint on each request's last block.
      return { anthropic: { cacheControl: { type: "ephemeral" } } } as never;
    default:
      return undefined;
  }
}

/**
 * The output limit sent. Chat Completions, Responses and Gemini count
 * reasoning tokens in it, and a model may reason without being asked, so only
 * one known not to reason gets the limit; others get the provider's default.
 * Anthropic adds its thinking budget on top of it, so its limit stays.
 */
export function outputLimit(target: Target, base: number | undefined) {
  let limit = base;
  if (target.protocol !== "anthropic" && reasoningSupport(target.model) !== false)
    limit = undefined;
  const cap = target.model.prefs.maxOutput;
  if (cap !== null) limit = limit === undefined ? cap : Math.min(limit, cap);
  return limit;
}

const isDeepSeekThinking = ({ model }: Target) =>
  /deepseek-(?:flash|v[4-9])/i.test(model.id) && reasoningSupport(model) !== false;

/**
 * DeepSeek answers 400 when a request with tools leaves out the reasoning of
 * an earlier tool call (its thinking mode guide). Where it is gone, cleared or
 * written by another model, an empty one stands in for it.
 */
function withReasoning(target: Target, messages: readonly ModelMessage[]): ModelMessage[] {
  if (target.protocol !== "chat" || !isDeepSeekThinking(target)) return [...messages];
  return messages.map((message) =>
    message.role === "assistant" &&
    typeof message.content !== "string" &&
    message.content.some((part) => part.type === "tool-call") &&
    !message.content.some((part) => part.type === "reasoning")
      ? { ...message, providerOptions: { openaiCompatible: { reasoning_content: "" } } }
      : message,
  );
}

/** DeepSeek's V4 models think unless told not to; saying nothing is not enough. */
function withoutThinking(target: Target) {
  const { protocol } = target;
  return isDeepSeekThinking(target) && (protocol === "chat" || protocol === "anthropic")
    ? { thinking: { type: "disabled" } }
    : undefined;
}

const NO_USAGE: Usage = { inputTokens: null, outputTokens: null, cachedInputTokens: null };

type SdkUsage = {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  inputTokenDetails?: { cacheReadTokens?: number | undefined };
  raw?: unknown;
};

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * OpenAI and Ollama put cached tokens in prompt_tokens_details.cached_tokens,
 * DeepSeek in prompt_cache_hit_tokens. Over Chat Completions the SDK's own
 * figure reads 0 when the provider says nothing, which would mean "no cache
 * hit"; the other protocols' figures come from fields those APIs define.
 */
function cachedOf(usage: SdkUsage, protocol: Protocol): number | null {
  const raw = (usage.raw && typeof usage.raw === "object" ? usage.raw : {}) as {
    prompt_tokens_details?: { cached_tokens?: unknown };
    prompt_cache_hit_tokens?: unknown;
  };
  const reported =
    count(raw.prompt_tokens_details?.cached_tokens) ?? count(raw.prompt_cache_hit_tokens);
  if (reported !== null || protocol === "chat") return reported;
  return count(usage.inputTokenDetails?.cacheReadTokens);
}

function usageOf(usage: SdkUsage, protocol: Protocol): Usage {
  return {
    inputTokens: count(usage.inputTokens),
    outputTokens: count(usage.outputTokens),
    cachedInputTokens: cachedOf(usage, protocol),
  };
}

function finishOf(reason: string): CallRecord["finish"] {
  return reason === "stop" ||
    reason === "length" ||
    reason === "content-filter" ||
    reason === "tool-calls"
    ? reason
    : "other";
}

export const callName = (target: Target) => `${target.provider.name} / ${target.model.id}`;

type Probe = "required" | "auto" | "text";

function invoke(target: Target, send: typeof fetch, req: StreamRequest): AsyncIterable<LlmEvent>;
function invoke(
  target: Target,
  send: typeof fetch,
  req: StepRequest,
  probe?: Probe,
): AsyncIterable<StepEvent>;
async function* invoke(
  target: Target,
  send: typeof fetch,
  req: StreamRequest | StepRequest,
  probe?: Probe,
): AsyncIterable<LlmEvent | StepEvent> {
  const { provider, model, protocol } = target;
  const secrets = secretsOf(provider);
  const started = performance.now();
  let firstTokenMs: number | null = null;
  let finish: CallRecord["finish"] = null;
  let usage: Usage = NO_USAGE;
  let failure: unknown = null;
  const noteError = (error: unknown) => {
    failure ??= error;
  };
  const steps = "tools" in req;
  // Probes, group summaries and tests never think; answers the reader sees do.
  const reasoning = !probe && (steps || req.reasoning === true);
  const limit = probe ? 16 : outputLimit(target, steps ? undefined : req.maxOutputTokens);
  if (!req.signal.aborted) {
    try {
      const sdk = await loadSdk();
      const fetch = shapeFetch({
        provider,
        protocol,
        endpoint: endpointOf(target),
        send,
        extraBody: {
          ...(!reasoning && !probe && withoutThinking(target)),
          ...parseExtraBody(model.prefs.extraBody),
        },
      });
      const result = sdk.ai.streamText({
        model: languageModel(sdk, target, fetch),
        system: req.system,
        messages: withReasoning(target, req.messages),
        maxOutputTokens: limit,
        temperature: model.prefs.temperature ?? undefined,
        topP: model.prefs.topP ?? undefined,
        reasoning: reasoning && target.effort ? target.effort : undefined,
        providerOptions: providerOptions(target),
        maxRetries: 1,
        abortSignal: req.signal,
        stopWhen: sdk.ai.isStepCount(1),
        tools: steps && probe !== "text" ? req.tools : undefined,
        toolApproval: steps ? req.toolApproval : undefined,
        toolCallConcurrency: 1,
        toolChoice: probe === "text" ? undefined : probe,
        onError: ({ error }) => noteError(error),
        onChunk: ({ chunk }) => {
          if (chunk.type === "text-delta" && chunk.text)
            firstTokenMs ??= performance.now() - started;
        },
        onStepEnd: (step) => {
          finish = finishOf(step.finishReason);
          usage = usageOf(step.usage, protocol);
        },
      });
      if (steps) {
        // The SDK updates the supplied message in place when previously
        // approved tools finish. Keep the caller's stored parts untouched.
        const stream = result.toUIMessageStream({
          // Reasoning and its provider metadata go back to the same model next step.
          sendReasoning: true,
          sendStart: false,
          redactToolErrors: true,
          // HTTP errors may arrive only as stream parts. Capture them before
          // the SDK replaces them with a generic UI error string.
          messageMetadata: ({ part }) => {
            if (part.type === "error") noteError(part.error);
            return undefined;
          },
        });
        for await (const message of sdk.ai.readUIMessageStream({
          stream,
          message: req.initialParts
            ? { id: "", role: "assistant", parts: structuredClone(req.initialParts) }
            : undefined,
          onError: noteError,
        })) {
          if (req.signal.aborted) break;
          yield { type: "parts", parts: message.parts };
        }
      } else {
        for await (const part of result.stream) {
          if (req.signal.aborted) break;
          if (part.type === "text-delta" && part.text) yield { type: "text", text: part.text };
          if (reasoning && part.type === "reasoning-delta" && part.text)
            yield { type: "reasoning", text: part.text };
          if (part.type === "error") noteError(part.error);
        }
      }
    } catch (error) {
      noteError(error);
    }
  }
  const aborted = req.signal.aborted;
  // A provider may ignore required and return plain text with HTTP 200. The
  // SDK flags that response; for this probe it is evidence of no tool calls.
  const ignoredChoice =
    probe === "required" &&
    failure instanceof Error &&
    failure.name === "AI_ToolChoiceViolationError";
  const error = aborted || !failure || ignoredChoice ? null : toLlmError(failure, secrets);
  const call: CallRecord = {
    model: callName(target),
    outcome: aborted ? "cancelled" : error ? "failed" : "success",
    finish: aborted || error ? null : finish,
    usage,
    firstTokenMs,
    totalMs: performance.now() - started,
    error,
  };
  yield { type: "end", call };
}

export function createLlm(target: Target, opts: { fetch: typeof fetch }): Llm {
  return {
    stream: (req) => invoke(target, opts.fetch, req),
    step: (req) => invoke(target, opts.fetch, req),
  };
}

const cancelled: LlmError = {
  kind: "unknown",
  status: null,
  retryAfterMs: null,
  message: "cancelled",
};

/** The smallest streamed request: does this protocol answer at all? */
export async function probeText(
  target: Target,
  opts: { fetch: typeof fetch; signal?: AbortSignal },
): Promise<{ ok: true; ms: number } | { ok: false; error: LlmError }> {
  const request: StepRequest = {
    system: "Reply with OK.",
    messages: [{ role: "user", content: "ping" }],
    tools: {},
    toolApproval: {},
    signal: opts.signal ?? new AbortController().signal,
  };
  for await (const event of invoke(target, opts.fetch, request, "text")) {
    if (event.type !== "end") continue;
    const { outcome, error, totalMs } = event.call;
    if (outcome === "success") return { ok: true, ms: Math.round(totalMs) };
    return { ok: false, error: error ?? cancelled };
  }
  return { ok: false, error: cancelled };
}

export type ModelTest =
  { ok: true; ms: number; toolCalls: boolean; protocol: Protocol } | { ok: false; error: LlmError };

/** Test a model without granting the probe any executable tools. */
export async function testModel(
  target: Target,
  opts: { fetch: typeof fetch; signal?: AbortSignal },
): Promise<ModelTest> {
  const request: StepRequest = {
    system: "Call the ping tool once.",
    messages: [{ role: "user", content: "ping" }],
    tools: { ping: { inputSchema: z.object({}) } },
    toolApproval: {},
    signal: opts.signal ?? new AbortController().signal,
  };
  const { protocol } = target;
  for (const choice of ["required", "auto"] as const) {
    let toolCalls = false;
    for await (const event of invoke(target, opts.fetch, request, choice)) {
      if (event.type === "parts") {
        toolCalls ||= event.parts.some(
          (p) => p.type === "tool-ping" && p.state === "input-available",
        );
        continue;
      }
      const { error, outcome, totalMs } = event.call;
      const ms = Math.round(totalMs);
      if (outcome === "success") return { ok: true, ms, toolCalls, protocol };
      if (error?.status === 400) {
        if (choice === "required") break;
        if (error.kind === "bad-request" && /tool/i.test(error.message))
          return { ok: true, ms, toolCalls: false, protocol };
      }
      return { ok: false, error: error ?? cancelled };
    }
  }
  return {
    ok: false,
    error: { kind: "unknown", status: null, retryAfterMs: null, message: "no result" },
  };
}
