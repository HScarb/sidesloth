import { displayName, type Model, modelInfo, type Provider } from "@sidesloth/llm/settings";
import { msg } from "./i18n";

// A channel can serve any maker. Only use its name for search, never for attribution.
const makers: [string, RegExp][] = [
  ["Anthropic", /^(anthropic|claude)/],
  ["OpenAI", /^(openai|gpt|chatgpt|o[134](?:\b|$)|codex)/],
  ["Google", /^(google|gemini|gemma)/],
  ["DeepSeek", /^deepseek/],
  ["xAI", /^(xai|x-ai|grok)/],
  ["Qwen", /^(qwen|alibaba|tongyi|qwq)/],
  ["Moonshot AI", /^(moonshot|kimi)/],
  ["Zhipu", /^(zhipu|z\.ai|zai\b|glm|chatglm|thudm)/],
  ["MiniMax", /^minimax/],
  ["Mistral", /^(mistral|mixtral|codestral|ministral|devstral)/],
  ["Xiaomi", /^(xiaomi|mimo)/],
  ["StepFun", /^step(?:fun|[-.\d])/],
  ["Meta", /^(meta\b|llama)/],
  ["ByteDance", /^(bytedance|doubao|seed[-\d])/],
  ["Cohere", /^(cohere|command-r)/],
];

function makerOf(id: string, maker?: string, family?: string, name?: string) {
  const declared = maker?.trim();
  // A wrapper such as openai/claude-... is less specific than the model itself.
  const parts = id.split(/[/:]/).reverse();
  for (const value of declared ? [declared] : [family, ...parts, name]) {
    if (!value) continue;
    const key = value.toLowerCase().trim();
    const rank = makers.findIndex(([, pattern]) => pattern.test(key));
    if (rank >= 0) return { maker: makers[rank]?.[0] ?? value, rank };
  }
  return { maker: declared || "", rank: makers.length + (declared ? 0 : 1) };
}

// Compare numeric versions, not sizes or dated snapshots. Prefer the stable alias.
function version(name: string) {
  const snapshot = name.match(/(?:^|[-@ ])(\d{4,8}(?:-\d\d){0,2})(?:\b|$)/)?.[1] ?? "";
  const base = name.replace(snapshot, "").replace(/\b[a-z]?\d+(?:\.\d+)?[bmkt]\b/gi, "");
  return {
    digits: (base.match(/\d+/g) ?? []).map(Number),
    preview: Number(/\b(preview|experimental|exp|alpha|beta)\b/i.test(name)),
    snapshot: snapshot.replaceAll("-", ""),
  };
}

export interface ModelEntry {
  provider: Provider;
  model: Model;
  name: string;
  maker: string;
  channel: string;
  search: string;
}

function entry(provider: Provider, model: Model) {
  const info = modelInfo(model);
  const name = displayName(model);
  const { maker, rank } = makerOf(model.id, info.maker, info.family, info.name);
  const channel = provider.name.trim() || msg("options_unnamed_provider");
  const search = [name, model.id, info.name, maker, info.maker, info.family, channel]
    .join(" ")
    .toLowerCase();
  const canonical =
    info.name && /\d/.test(info.name) ? info.name : (model.id.split("/").at(-1) ?? model.id);
  return {
    provider,
    model,
    name,
    maker,
    channel,
    search,
    rank,
    released: info.released ?? "",
    ...version(canonical),
  };
}

// Sort once per catalog change, not on every search key or scroll event.
export function modelEntries(providers: readonly Provider[], enabledOnly: boolean): ModelEntry[] {
  const rows: ReturnType<typeof entry>[] = [];
  for (const provider of providers) {
    if (enabledOnly && !provider.enabled) continue;
    for (const model of provider.models) {
      if (!enabledOnly || model.enabled) rows.push(entry(provider, model));
    }
  }
  const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const labelled = rows.some((row) => row.maker);
  return rows.sort((a, b) => {
    const group = a.rank - b.rank || natural.compare(a.maker, b.maker);
    if (group) return group;
    if (!a.maker && labelled) return natural.compare(a.name, b.name);
    if (a.released !== b.released) return b.released.localeCompare(a.released);
    if (!a.maker) return 0;
    for (let i = 0; i < Math.min(a.digits.length, b.digits.length); i++) {
      const delta = (b.digits[i] ?? 0) - (a.digits[i] ?? 0);
      if (delta) return delta;
    }
    return (
      b.digits.length - a.digits.length ||
      a.preview - b.preview ||
      Number(!!a.snapshot) - Number(!!b.snapshot) ||
      natural.compare(b.snapshot, a.snapshot)
    );
  });
}

export function matchModels(rows: readonly ModelEntry[], query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return terms[0] ? rows.filter((row) => terms.every((term) => row.search.includes(term))) : rows;
}
