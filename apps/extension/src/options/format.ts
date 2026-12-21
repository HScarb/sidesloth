import { type LlmError, type Protocol, redact } from "@sidesloth/llm";
import { errorMessage } from "../ui/errors";
import { type MessageKey, msg } from "../ui/i18n";
import { hostOf } from "./rules";

export const protocolName: Record<Protocol, MessageKey> = {
  chat: "options_protocol_chat",
  responses: "options_protocol_responses",
  anthropic: "options_protocol_anthropic",
  gemini: "options_protocol_gemini",
};
export const protocolSub: Record<Protocol, MessageKey> = {
  chat: "options_protocol_chat_sub",
  responses: "options_protocol_responses_sub",
  anthropic: "options_protocol_anthropic_sub",
  gemini: "options_protocol_gemini_sub",
};

export function formatMs(ms: number | undefined) {
  if (ms === undefined) return "";
  return ms >= 1000
    ? msg("options_seconds", (ms / 1000).toFixed(1))
    : msg("options_milliseconds", String(Math.round(ms)));
}

export function formatTokens(n: number | null | undefined) {
  if (!n) return "";
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`;
  return `${n % 1024 ? Math.round(n / 1000) : n / 1024}K`;
}

/**
 * The text a failed detection or test shows and stores. The message is
 * already redacted by the gateway; secrets are removed once more because it is
 * written to storage.
 */
export function errorText(
  error: LlmError | null,
  endpoint: string | undefined,
  secrets: readonly string[],
): string {
  if (!error) return msg("options_no_probe_model");
  const host = hostOf(endpoint ?? "");
  if (error.kind === "network" && host) return msg("options_unreachable", host);
  if (error.kind === "no-permission" && host) return msg("options_not_granted", host);
  const message = error.message.trim() || msg(errorMessage[error.kind]);
  const status = error.status && !message.includes(String(error.status)) ? `${error.status} ` : "";
  return redact(`${status}${message}`, secrets);
}

/** ARIA state attributes take the strings "true" and "false". */
export const flag = (value: boolean) => (value ? "true" : "false");
