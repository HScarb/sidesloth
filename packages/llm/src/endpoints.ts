// Ported from magpie (https://github.com/yetone/magpie), MIT License,
// Copyright (c) 2026 yetone: DetectBase and geminiVersioned
// (internal/provider/detect.go, gemini_api.go), missingV1 and Versioned
// (internal/provider/test.go, internal/catalog/live.go), AuthHeaders and
// isClaude (internal/provider/test.go), openAIModel
// (internal/provider/provider.go) and detectModel
// (internal/provider/detect.go). See THIRD_PARTY_NOTICES.md.
import type { Protocol } from "./settings";

const ENDPOINT_SUFFIXES = ["/chat/completions", "/responses", "/v1/messages", "/messages"];
// A Gemini endpoint or model list pasted whole: …/models/gemini-2.5-pro:generateContent?alt=sse.
const GEMINI_METHOD = /\/models(?:\/[^/?#]*)?(?:[?#].*)?$/;

const trimSlash = (url: string) => url.replace(/\/+$/, "");

function pathOf(url: string): string | null {
  try {
    return new URL(url).pathname.replace(/^\/+|\/+$/g, "");
  } catch {
    return null;
  }
}

/** A path segment like v1, v3, v4 or v1beta: the vendor's API as written. */
export function versioned(url: string): boolean {
  const path = pathOf(url) ?? "";
  return path.split("/").some((seg) => /^[vV][0-9]/.test(seg));
}

/** The URL the user typed, cut back to a base: endpoints pasted whole lose their method. */
function base(input: string): string {
  let url = trimSlash(input.trim());
  for (const end of ENDPOINT_SUFFIXES) {
    if (url.endsWith(end)) url = url.slice(0, -end.length);
  }
  return trimSlash(url.replace(GEMINI_METHOD, ""));
}

/** The provider package's baseURL for protocol, from one URL the user typed. */
export function deriveEndpoint(input: string, protocol: Protocol): string {
  const url = base(input);
  if (!url) return "";
  const path = pathOf(url);
  if (path === null) return url;
  switch (protocol) {
    case "anthropic":
      // The SDK appends /messages; the root plus /v1 is where Anthropic's API lives.
      return `${url.replace(/\/v1$/, "")}/v1`;
    case "gemini":
      if (path === "v1") return `${url}beta`;
      return path === "" ? `${url}/v1beta` : url;
    default:
      return path === "" ? `${url}/v1` : url;
  }
}

/** For an OpenAI-style base with no version in its path, the same base under /v1 to try next. */
export function missingV1(endpoint: string, protocol: Protocol): string | null {
  if (protocol !== "chat" && protocol !== "responses") return null;
  const url = trimSlash(endpoint);
  if (!url || versioned(url) || pathOf(url) === null) return null;
  return `${url}/v1`;
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** Headers carrying key for a request to endpoint over protocol. */
export function authHeaders(
  protocol: Protocol,
  endpoint: string,
  key: string,
  bearer = false,
): Record<string, string> {
  if (!key) return {};
  if (protocol === "gemini" && !bearer) return { "x-goog-api-key": key };
  if (protocol === "anthropic") {
    const host = hostOf(endpoint);
    // Anthropic's own API wants x-api-key alone; compatible relays may take only a Bearer.
    if (host === "anthropic.com" || host.endsWith(".anthropic.com")) return { "x-api-key": key };
    return { "x-api-key": key, authorization: `Bearer ${key}` };
  }
  return { authorization: `Bearer ${key}` };
}

export const AUTH_HEADERS = ["authorization", "x-api-key", "x-goog-api-key"];

const bare = (id: string) => id.toLowerCase().slice(id.lastIndexOf("/") + 1);
export const isClaude = (id: string) => bare(id).startsWith("claude");
export function isOpenAIModel(id: string) {
  const m = bare(id);
  return m.startsWith("gpt-") || m.startsWith("codex") || /^o[0-9]/.test(m);
}
const NOT_CHAT =
  /embed|rerank|tts|whisper|transcri|speech|audio|image|dall-e|imagen|veo|moderation/i;
export const chats = (id: string) => !NOT_CHAT.test(id);

/** The model of ids to probe protocol with: one made for it, else the first that chats. */
export function probeModel(ids: readonly string[], protocol: Protocol): string | null {
  const made = (id: string) => {
    switch (protocol) {
      case "anthropic":
        return isClaude(id);
      case "responses":
        return isOpenAIModel(id);
      case "gemini":
        return id.toLowerCase().includes("gemini");
      default:
        return !isClaude(id);
    }
  };
  const usable = ids.filter(chats);
  return usable.find(made) ?? usable[0] ?? null;
}
