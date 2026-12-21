// Maps whatever the AI SDK, fetch or the provider threw into an LlmError,
// with the provider's keys, header values and anything shaped like a key
// removed from the message.
// The AI SDK's error classes are matched by name, not imported, so importing
// this module does not pull the SDK into the side panel's first load.
import type { LlmError, LlmErrorKind } from "./types";

type ApiCallError = Error & {
  statusCode?: number;
  responseHeaders?: Record<string, string>;
  responseBody?: string;
};

const isNamed = (error: unknown, name: string): error is Error =>
  error instanceof Error && error.name === name;

/** Thrown by an injected fetch that refuses a request, such as the extension's guarded fetch. */
export class FetchBlockedError extends Error {
  override name = "FetchBlockedError";
}

const KEYLIKE = /\b(?:sk|pk|key|api)[-_][A-Za-z0-9_\-*.]{6,}/gi;
const MAX_MESSAGE = 300;

/** secrets: every key and header value of the provider; short values are left alone. */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  // Longest first, so a value containing another is removed whole.
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (secret.length >= 4) out = out.split(secret).join("[redacted]");
  }
  return out.replace(KEYLIKE, "[redacted]").slice(0, MAX_MESSAGE);
}

function retryAfter(headers: Record<string, string> | undefined): number | null {
  if (!headers) return null;
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const ms = Number(lower["retry-after-ms"]);
  if (Number.isFinite(ms) && ms >= 0) return ms;
  const value = lower["retry-after"];
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

const CONTEXT =
  /context[ _-]?length|maximum context|too many tokens|context window|reduce the length/i;

function kindFor(status: number, body: string): LlmErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate-limit";
  if (status === 408) return "timeout";
  if (status === 409 || status >= 500) return "server";
  if (status === 400 && CONTEXT.test(body)) return "context-length";
  if (status === 413) return "context-length";
  return "bad-request";
}

export function toLlmError(error: unknown, secrets: readonly string[]): LlmError {
  const cause = isNamed(error, "AI_RetryError")
    ? (error as Error & { lastError?: unknown }).lastError
    : error;
  if (isNamed(cause, "AI_APICallError")) {
    const api = cause as ApiCallError;
    const status = api.statusCode ?? null;
    const body = `${api.message} ${api.responseBody ?? ""}`;
    // A body that breaks after a 200 arrives wrapped as an API call error
    // with the successful status; it is a dropped connection, not a bad request.
    const broken = status === null || status < 400;
    return {
      kind: broken ? "network" : kindFor(status, body),
      status: broken ? null : status,
      retryAfterMs: status === 429 ? retryAfter(api.responseHeaders) : null,
      message: redact(api.message, secrets),
    };
  }
  const plain = cause instanceof Error ? cause : null;
  if (plain?.name === "FetchBlockedError" || cause instanceof FetchBlockedError) {
    return {
      kind: "no-permission",
      status: null,
      retryAfterMs: null,
      message: redact(plain?.message ?? "", secrets),
    };
  }
  if (plain?.name === "TimeoutError") {
    return {
      kind: "timeout",
      status: null,
      retryAfterMs: null,
      message: redact(plain.message, secrets),
    };
  }
  // A TypeError from fetch has no status: offline, DNS, a reset stream. The
  // guarded fetch has already checked host permission before sending.
  if (cause instanceof TypeError) {
    return {
      kind: "network",
      status: null,
      retryAfterMs: null,
      message: redact(cause.message, secrets),
    };
  }
  return {
    kind: "unknown",
    status: null,
    retryAfterMs: null,
    message: redact(plain?.message ?? String(cause), secrets),
  };
}

/** A non-2xx answer to a request the SDK did not send (model lists). */
export function httpError(
  status: number,
  body: string,
  secrets: readonly string[],
  headers?: Record<string, string>,
): LlmError {
  const error = Object.assign(new Error(`HTTP ${status}: ${body.slice(0, 200)}`), {
    name: "AI_APICallError",
    statusCode: status,
    responseBody: body,
    responseHeaders: headers,
  });
  return toLlmError(error, secrets);
}
