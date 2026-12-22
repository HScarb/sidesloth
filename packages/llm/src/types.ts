import type {
  FilePart,
  ModelMessage,
  TextPart,
  ToolApprovalConfiguration,
  ToolSet,
  UIMessage,
} from "ai";

/** Kept only to read call records saved before there was a single model. */
export type Tier = "main" | "cheap";
/** Parts only when an image or a PDF sits between the text. */
export type UserContent = string | (TextPart | FilePart)[];
export type ChatMessage =
  { role: "user"; content: UserContent } | { role: "assistant"; content: string };

/** An image or a PDF, sent inside the request as base64. */
export const filePart = (mediaType: string, filename: string, data: string): FilePart => ({
  type: "file",
  mediaType,
  filename,
  // Untagged, the SDK would first try to read the string as a URL.
  data: { type: "data", data },
});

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
  /** "provider name / model id". */
  model: string;
  tier?: Tier;
  outcome: "success" | "failed" | "cancelled";
  finish: "stop" | "length" | "tool-calls" | "content-filter" | "other" | null;
  usage: Usage;
  firstTokenMs: number | null;
  totalMs: number;
  error: LlmError | null;
};

export type LlmEvent =
  | { type: "reasoning"; text: string }
  | { type: "text"; text: string }
  | { type: "end"; call: CallRecord };

export type StreamRequest = {
  /** Kept stable across calls so providers can reuse the prompt prefix cache. */
  system: string;
  messages: readonly ChatMessage[];
  maxOutputTokens?: number;
  /** An answer the reader sees: the user's reasoning effort applies to it. */
  reasoning?: boolean;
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
  /** One Agent step. Each snapshot replaces the previous one, then a single end. */
  step(req: StepRequest): AsyncIterable<StepEvent>;

  /**
   * Iterate once. The last event is always "end"; success, failure and
   * cancellation are told apart by call.outcome, and the iterator does not
   * throw for model or network errors. After the signal aborts no more text
   * events arrive.
   */
  stream(req: StreamRequest): AsyncIterable<LlmEvent>;
}
