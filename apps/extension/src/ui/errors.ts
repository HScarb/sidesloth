import type { CallRecord, LlmError, LlmErrorKind } from "@sidesloth/llm";
import type { MessageKey } from "./i18n";

export type PanelErrorKind =
  | LlmErrorKind
  | "no-provider"
  | "settings-unreadable"
  | "video-changed"
  | "markdown-recipient"
  | "not-sent"
  | "busy"
  | "history-error"
  | "connect-page-changed"
  | "tabs-closed"
  | "tabs-denied"
  | "tabs-unavailable"
  | "excerpts-full"
  | "excerpts-cut"
  | "excerpts-editable"
  | "capture-failed";

export const errorMessage: Record<PanelErrorKind, MessageKey> = {
  "connect-page-changed": "connect_page_changed",
  "tabs-closed": "tabs_closed",
  "tabs-denied": "needs_grant",
  "tabs-unavailable": "tabs_unavailable",
  "excerpts-full": "excerpts_full",
  "excerpts-cut": "excerpts_cut",
  "excerpts-editable": "excerpts_editable",
  "capture-failed": "capture_failed",
  "video-changed": "video_handoff_changed",
  "markdown-recipient": "md_recipient_changed",
  "not-sent": "error_not_sent",
  busy: "error_busy",
  "history-error": "error_history",
  auth: "error_auth",
  "rate-limit": "error_rate_limit",
  timeout: "error_timeout",
  "context-length": "error_context_length",
  "bad-request": "error_bad_request",
  server: "error_server",
  network: "error_network",
  "no-permission": "error_no_permission",
  unknown: "error_unknown",
  "no-provider": "error_no_provider",
  "settings-unreadable": "error_settings_unreadable",
};

/** The provider's own words, already redacted by the gateway. */
export function errorDetail({ status, message }: LlmError): string {
  return status && !message.includes(String(status)) ? `${status} ${message}` : message;
}

/** Why the provider ended an answer that is not usable. */
export function finishDetail({ finish, usage }: Pick<CallRecord, "finish" | "usage">): string {
  const tokens = usage.outputTokens;
  return [finish, tokens !== null && `${tokens} output tokens`].filter(Boolean).join(", ");
}
