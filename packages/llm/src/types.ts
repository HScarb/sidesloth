import type { ModelMessage, ToolApprovalConfiguration, ToolSet, UIMessage } from "ai";

export type ProviderConfig = {
  /** Later: "anthropic" | "google" | ..., each loaded on demand. */
  kind: "openai-compatible";
  /** For example https://api.openai.com/v1; a local Ollama is http://localhost:11434/v1. */
  baseURL: string;
  /** May be empty for local models. */
  apiKey: string;
  mainModel: string;
  /** null: the cheap tier uses mainModel. */
  cheapModel: string | null;
};

export type Tier = "main" | "cheap";
export type ChatMessage = { role: "user" | "assistant"; content: string };

export type Usage = {
  /** null when the provider did not report it; never guessed as 0. */
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
};

export type LlmErrorKind =
  | "auth"
  | "rate-limit"
  | "timeout"
  | "context-length"
  | "bad-request"
  | "server"
  | "network"
  | "no-permission"
  | "unknown";

/** Redacted: message never holds the API key. */
export type LlmError = {
  kind: LlmErrorKind;
  status: number | null;
  retryAfterMs: number | null;
  message: string;
};

/** One record per model call, whether it succeeded, failed or was cancelled. */
export type CallRecord = {
  model: string;
  tier: Tier;
  outcome: "success" | "failed" | "cancelled";
  finish: "stop" | "length" | "tool-calls" | "content-filter" | "other" | null;
  usage: Usage;
  firstTokenMs: number | null;
  totalMs: number;
  error: LlmError | null;
};

export type LlmEvent = { type: "text"; text: string } | { type: "end"; call: CallRecord };

export type StreamRequest = {
  tier: Tier;
  /** Kept stable across calls so providers can reuse the prompt prefix cache. */
  system: string;
  messages: readonly ChatMessage[];
  maxOutputTokens?: number;
  signal: AbortSignal;
};

export type StepRequest = {
  system: string;
  messages: ModelMessage[];
  tools: ToolSet;
  toolApproval: ToolApprovalConfiguration<ToolSet, unknown>;
  /** Only the approval-responded tools whose results will precede the new step. */
  initialParts?: UIMessage["parts"];
  signal: AbortSignal;
};

export type StepEvent =
  { type: "parts"; parts: UIMessage["parts"] } | { type: "end"; call: CallRecord };

export interface Llm {
  /** One main-model step. Each snapshot replaces the previous one, then a single end. */
  step(req: StepRequest): AsyncIterable<StepEvent>;

  /**
   * Iterate once. The last event is always "end"; success, failure and
   * cancellation are told apart by call.outcome, and the iterator does not
   * throw for model or network errors. After the signal aborts no more text
   * events arrive.
   */
  stream(req: StreamRequest): AsyncIterable<LlmEvent>;
}
