// The Gemini list rules (models/ prefix, generateContent only, Bearer after
// a 401) are ported from magpie's FetchGemini (internal/catalog/gemini_list.go,
// https://github.com/yetone/magpie), MIT License, Copyright (c) 2026 yetone.
// See THIRD_PARTY_NOTICES.md.
//
// Keep the provider's own declarations separate from the packaged defaults.
// Field names and MIME normalization follow magpie's internal/catalog/live.go.
import { httpError, toLlmError } from "./errors";
import { endpointOf } from "./gateway";
import { secretsOf, shapeFetch } from "./request";
import {
  type ApiKey,
  EFFORTS,
  type Effort,
  type Model,
  type Protocol,
  type Provider,
} from "./settings";
import type { LlmError } from "./types";

export type ListedModel = { id: string } & Model["info"];
export type ListResult = { ok: true; models: ListedModel[] } | { ok: false; error: LlmError };

const MAX_PAGES = 20;
type Json = Record<string, unknown>;

const positive = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;

function listed(entry: Json, protocol: Protocol): ListedModel | null {
  let id =
    typeof entry.id === "string" ? entry.id : typeof entry.name === "string" ? entry.name : "";
  if (protocol === "gemini") {
    id = id.replace(/^models\//, "");
    const methods = entry.supportedGenerationMethods;
    // The list also has embedding (embedContent), Imagen (predict) and Veo models.
    if (Array.isArray(methods) && methods.length && !methods.includes("generateContent"))
      return null;
  }
  if (!id.trim()) return null;
  const contextWindow =
    positive(entry.context_length) ??
    positive(entry.context_window) ??
    positive(entry.max_context_length) ??
    positive(entry.max_input_tokens) ??
    positive(entry.inputTokenLimit);
  const maxOutput = positive(entry.max_output_tokens) ?? positive(entry.outputTokenLimit);
  const name =
    text(entry.display_name) ??
    text(entry.displayName) ??
    (protocol !== "gemini" ? text(entry.name) : undefined);
  const parameters = strings(entry.supported_parameters);
  const tools = bool(entry.tool_call) ?? (parameters.includes("tools") || undefined);
  const alwaysThinks =
    entry.supports_thinking_type === "only" || object(entry.reasoning)?.type === "only";
  const options = Array.isArray(entry.reasoning_options) ? entry.reasoning_options.map(object) : [];
  const toggle = options.some((option) => option?.type === "toggle");
  const budget = options.some((option) => option?.type === "budget_tokens");
  const levels =
    entry.supported_reasoning_levels ??
    entry.reasoning_levels ??
    options.find((option) => option?.type === "effort")?.values;
  const efforts = levelsOf(levels);
  const reasoning =
    bool(entry.thinking) ??
    bool(entry.reasoning) ??
    (alwaysThinks ||
      efforts.length > 0 ||
      toggle ||
      budget ||
      parameters.includes("reasoning") ||
      parameters.includes("reasoning_effort") ||
      undefined);
  // LiteLLM may ship an empty Codex list for a model it knows nothing about.
  // Magpie publishes both shapes, including an explicit [] for levelless models.
  const noLevels = Array.isArray(entry.reasoning_levels) && !entry.reasoning_levels.length;
  return {
    id,
    ...(name && name !== id && { name }),
    ...(contextWindow !== undefined && { contextWindow }),
    ...(maxOutput !== undefined && { maxOutput }),
    ...(tools !== undefined && { tools }),
    ...(reasoning !== undefined && { reasoning }),
    ...(alwaysThinks && { alwaysThinks }),
    ...(toggle && { toggle }),
    ...(budget && { budget }),
    ...((efforts.length || noLevels || toggle || budget) && { efforts }),
    ...inputsOf(entry),
  };
}

const object = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined;
const text = (value: unknown) => (typeof value === "string" ? value.trim() : undefined);
const bool = (value: unknown) => (typeof value === "boolean" ? value : undefined);
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === "string" && !!item.trim())
        .map((item) => item.trim().toLowerCase())
    : [];

function levelsOf(value: unknown): Effort[] {
  if (!Array.isArray(value)) return [];
  const names = strings(value.map((item) => object(item)?.effort ?? item));
  const offered = new Set(
    names.map((name) => (name === "extra_high" ? "xhigh" : name === "light" ? "low" : name)),
  );
  return EFFORTS.filter((level) => offered.has(level));
}

/** OpenRouter can read PDFs for models that cannot, so a missing "file" proves nothing. */
function inputsOf(entry: Json): Pick<ListedModel, "images" | "pdf"> {
  const inputs = strings(
    object(entry.modalities)?.input ??
      entry.input_modalities ??
      object(entry.architecture)?.input_modalities ??
      entry.modalities,
  );
  const images =
    bool(entry.supports_images) ??
    (inputs.length
      ? inputs.some((kind) => kind === "image" || kind.startsWith("image/"))
      : undefined);
  return {
    ...(images !== undefined && { images }),
    ...(inputs.some((kind) => kind === "file" || kind === "pdf" || kind === "application/pdf") && {
      pdf: true,
    }),
  };
}

type Page = { entries: Json[]; next: string | null };

function pageOf(body: Json, protocol: Protocol): Page {
  const list = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
  const entries = list.filter((e): e is Json => !!e && typeof e === "object");
  if (protocol === "gemini") {
    const token = body.nextPageToken;
    return { entries, next: typeof token === "string" && token ? token : null };
  }
  const last = body.last_id ?? (entries.at(-1)?.id as unknown);
  return { entries, next: body.has_more === true && typeof last === "string" ? last : null };
}

function pageUrl(base: string, protocol: Protocol, next: string | null) {
  const url = new URL(`${base}/models`);
  if (protocol === "anthropic") url.searchParams.set("limit", "1000");
  if (protocol === "gemini") url.searchParams.set("pageSize", "1000");
  if (next) {
    const param =
      protocol === "gemini" ? "pageToken" : protocol === "anthropic" ? "after_id" : "after";
    url.searchParams.set(param, next);
  }
  return url.href;
}

export async function listModels(
  provider: Provider,
  protocol: Protocol,
  opts: { fetch: typeof fetch; keys?: ApiKey[]; signal?: AbortSignal },
): Promise<ListResult> {
  const base = endpointOf({ provider, protocol });
  const secrets = secretsOf(provider);
  if (!base) return { ok: false, error: httpError(404, "no endpoint", secrets) };
  const headers: Record<string, string> = { accept: "application/json" };
  if (protocol === "anthropic") headers["anthropic-version"] = "2023-06-01";
  const shaped = (bearer: boolean) =>
    shapeFetch({ provider, protocol, endpoint: base, send: opts.fetch, keys: opts.keys, bearer });
  let send = shaped(false);
  const models: ListedModel[] = [];
  const seen = new Set<string>();
  let next: string | null = null;
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = pageUrl(base, protocol, next);
      let response = await send(url, { method: "GET", headers, signal: opts.signal });
      if (response.status === 401 && protocol === "gemini" && page === 0) {
        // Some relays take the Gemini key only as a Bearer token.
        await response.body?.cancel().catch(() => undefined);
        send = shaped(true);
        response = await send(url, { method: "GET", headers, signal: opts.signal });
      }
      const text = await response.text();
      if (!response.ok) return { ok: false, error: httpError(response.status, text, secrets) };
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return { ok: false, error: httpError(502, "not a model list", secrets) };
      }
      if (!body || typeof body !== "object") break;
      const result = pageOf(body as Json, protocol);
      for (const entry of result.entries) {
        const model = listed(entry, protocol);
        if (model && !seen.has(model.id)) {
          seen.add(model.id);
          models.push(model);
        }
      }
      if (!result.next || result.next === next) break;
      next = result.next;
    }
  } catch (error) {
    return { ok: false, error: toLlmError(error, secrets) };
  }
  return { ok: true, models };
}
