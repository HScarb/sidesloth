// AI SDK is loaded on demand so the side panel's cold start never pays for it.
import * as z from "zod/mini";
import { toLlmError } from "./errors";
import type {
  CallRecord,
  Llm,
  LlmError,
  LlmEvent,
  ProviderConfig,
  StepEvent,
  StepRequest,
  StreamRequest,
  Usage,
} from "./types";

async function loadSdk() {
  const [ai, provider] = await Promise.all([import("ai"), import("@ai-sdk/openai-compatible")]);
  return {
    streamText: ai.streamText,
    isStepCount: ai.isStepCount,
    readUIMessageStream: ai.readUIMessageStream,
    createOpenAICompatible: provider.createOpenAICompatible,
  };
}

// The worker must not wait 30s for a response. Bound each fetch attempt, not
// the body stream: a long answer still needs to honour cancellation afterwards.
function withHeaderTimeout(send: typeof fetch): typeof fetch {
  return async (input, init) => {
    const timeout = new AbortController();
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal;
    const timer = setTimeout(() => {
      timeout.abort(new DOMException("Timed out waiting for response headers", "TimeoutError"));
    }, 25_000);
    try {
      return await send(input, { ...init, signal });
    } finally {
      clearTimeout(timer);
    }
  };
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

function usageOf(usage: SdkUsage): Usage {
  return {
    inputTokens: count(usage.inputTokens),
    outputTokens: count(usage.outputTokens),
    cachedInputTokens: cachedOf(usage.raw),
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

function invoke(
  config: ProviderConfig,
  send: typeof fetch,
  req: StreamRequest,
): AsyncIterable<LlmEvent>;
function invoke(
  config: ProviderConfig,
  send: typeof fetch,
  req: StepRequest,
  probe?: "required" | "auto",
): AsyncIterable<StepEvent>;
async function* invoke(
  config: ProviderConfig,
  send: typeof fetch,
  req: StreamRequest | StepRequest,
  probe?: "required" | "auto",
): AsyncIterable<LlmEvent | StepEvent> {
  const tier = "tier" in req ? req.tier : "main";
  const model = tier === "cheap" && config.cheapModel ? config.cheapModel : config.mainModel;
  const started = performance.now();
  let firstTokenMs: number | null = null;
  let finish: CallRecord["finish"] = null;
  let usage: Usage = NO_USAGE;
  let failure: unknown = null;
  const noteError = (error: unknown) => {
    failure ??= error;
  };
  if (!req.signal.aborted) {
    try {
      const { streamText, createOpenAICompatible, isStepCount, readUIMessageStream } =
        await loadSdk();
      const provider = createOpenAICompatible({
        name: "openai-compatible",
        baseURL: config.baseURL,
        apiKey: config.apiKey || undefined,
        includeUsage: true,
        fetch: withHeaderTimeout(send),
      });
      // A string model id would route through the AI SDK's hosted gateway.
      const result = streamText({
        model: provider.chatModel(model),
        system: req.system,
        messages: [...req.messages],
        maxOutputTokens: "tier" in req ? req.maxOutputTokens : probe ? 16 : undefined,
        maxRetries: 1,
        abortSignal: req.signal,
        stopWhen: isStepCount(1),
        tools: "tools" in req ? req.tools : undefined,
        toolApproval: "tools" in req ? req.toolApproval : undefined,
        toolCallConcurrency: 1,
        toolChoice: probe,
        onError: ({ error }) => noteError(error),
        onChunk: ({ chunk }) => {
          if (chunk.type === "text-delta" && chunk.text)
            firstTokenMs ??= performance.now() - started;
        },
        onStepEnd: (step) => {
          finish = finishOf(step.finishReason);
          usage = usageOf(step.usage);
        },
      });
      if ("tools" in req) {
        // The SDK updates the supplied message in place when previously
        // approved tools finish. Keep the caller's stored parts untouched.
        const stream = result.toUIMessageStream({
          sendReasoning: false,
          sendStart: false,
          redactToolErrors: true,
          // HTTP errors may arrive only as stream parts. Capture them before
          // the SDK replaces them with a generic UI error string.
          messageMetadata: ({ part }) => {
            if (part.type === "error") noteError(part.error);
            return undefined;
          },
        });
        for await (const message of readUIMessageStream({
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
  const error = aborted || !failure || ignoredChoice ? null : toLlmError(failure, config.apiKey);
  const call: CallRecord = {
    model,
    tier,
    outcome: aborted ? "cancelled" : error ? "failed" : "success",
    finish: aborted || error ? null : finish,
    usage,
    firstTokenMs,
    totalMs: performance.now() - started,
    error,
  };
  yield { type: "end", call };
}

export function createLlm(config: ProviderConfig, opts: { fetch: typeof fetch }): Llm {
  return {
    stream: (req) => invoke(config, opts.fetch, req),
    step: (req) => invoke(config, opts.fetch, req),
  };
}

/** Test the main model without granting the probe any executable tools. */
export async function checkProvider(
  config: ProviderConfig,
  opts: { fetch: typeof fetch; signal?: AbortSignal },
): Promise<{ ok: true; model: string; toolCalls: boolean } | { ok: false; error: LlmError }> {
  const request: StepRequest = {
    system: "Call the ping tool once.",
    messages: [{ role: "user", content: "ping" }],
    tools: { ping: { inputSchema: z.object({}) } },
    toolApproval: {},
    signal: opts.signal ?? new AbortController().signal,
  };
  for (const choice of ["required", "auto"] as const) {
    let toolCalls = false;
    for await (const event of invoke(config, opts.fetch, request, choice)) {
      if (event.type === "parts") {
        toolCalls ||= event.parts.some(
          (p) => p.type === "tool-ping" && p.state === "input-available",
        );
        continue;
      }
      const { error, outcome, model } = event.call;
      if (outcome === "success") return { ok: true, model, toolCalls };
      if (error?.status === 400) {
        if (choice === "required") break;
        if (error.kind === "bad-request" && /tool/i.test(error.message))
          return { ok: true, model, toolCalls: false };
      }
      return {
        ok: false,
        error: error ?? { kind: "unknown", status: null, retryAfterMs: null, message: "cancelled" },
      };
    }
  }
  return {
    ok: false,
    error: { kind: "unknown", status: null, retryAfterMs: null, message: "no result" },
  };
}
