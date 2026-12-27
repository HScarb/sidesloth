import { msg } from "./i18n";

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
