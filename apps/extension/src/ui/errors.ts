import type { LlmErrorKind } from "@sidesloth/llm";
import type { MessageKey } from "./i18n";

export type PanelErrorKind =
  LlmErrorKind | "no-provider" | "settings-unreadable" | "not-sent" | "busy" | "history-error";

export const errorMessage: Record<PanelErrorKind, MessageKey> = {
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
