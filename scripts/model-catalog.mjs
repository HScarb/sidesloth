// Ported from magpie's internal/catalog/{catalog_votes,catalog,names}.go and
// internal/provider/models.go, https://github.com/yetone/magpie (8db5229ec).
// MIT License, Copyright (c) 2026 yetone. See THIRD_PARTY_NOTICES.md.
// Node 24: node scripts/model-catalog.mjs ../magpie/internal/catalog/bundled/api.json.gz [models.json]
// No network, credentials or local provider configuration are consulted.
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  bare,
  effortNames,
  sameModel,
  snapshotBase,
  versionless,
} from "../packages/llm/src/model-catalog.ts";

function read(path) {
  const input = readFileSync(path);
  return JSON.parse((path.endsWith(".gz") ? gunzipSync(input) : input).toString("utf8"));
}
const [, , source, labFile] = process.argv;
if (!source) throw Error("Expected api.json[.gz] and optionally models.json[.gz]");
const catalog = read(source);
const labs = labFile ? read(labFile) : {};
const output = new URL("../apps/extension/public/model-catalog.json", import.meta.url);

// Maker order for borrowedEffortsNow. A host selling other labs' models has
// authority over its own endpoint, not over those models on every relay.
const makers = [
  "anthropic",
  "openai",
  "google",
  "deepseek",
  "xai",
  "meta",
  "moonshotai",
  "moonshotai-cn",
  "kimi-code-plan-global",
  "kimi-code-plan-cn",
  "zhipuai",
  "zai",
  "minimax",
  "minimax-cn",
  "stepfun-ai-step-plan",
  "stepfun-ai",
  "stepfun-step-plan",
  "stepfun",
  "xiaomi-token-plan-cn",
  "xiaomi",
  "longcat",
  "alibaba",
  "alibaba-cn",
  "alibaba-token-plan-cn",
  "alibaba-token-plan",
  "mistral",
];
const labNames = new Map(
  Object.entries({
    "bytedance-seed": "ByteDance",
    nvidia: "NVIDIA",
    ibm: "IBM",
    inclusionai: "inclusionAI",
    nousresearch: "Nous Research",
    voyageai: "Voyage AI",
    elevenlabs: "ElevenLabs",
  }),
);
function maker(id) {
  if (id)
    return (
      labNames.get(id) ??
      catalog[id]?.name?.split(" (")[0] ??
      id.charAt(0).toUpperCase() + id.slice(1)
    );
}

// Some models.dev entries use an SDK's default URL, so have no api field.
const defaults = {
  openai: "api.openai.com",
  anthropic: "api.anthropic.com",
  google: "generativelanguage.googleapis.com",
  xai: "api.x.ai",
  mistral: "api.mistral.ai",
  groq: "api.groq.com",
  cohere: "api.cohere.com",
  vercel: "ai-gateway.vercel.sh",
  deepinfra: "api.deepinfra.com",
  perplexity: "api.perplexity.ai",
  togetherai: "api.together.xyz",
  venice: "api.venice.ai",
  cerebras: "api.cerebras.ai",
  aihubmix: "aihubmix.com",
  "google-vertex": "aiplatform.googleapis.com",
  "cloudflare-ai-gateway": "gateway.ai.cloudflare.com",
};
const routes = new Map();
function route(pid, host, path = "") {
  if (!routes.has(host)) routes.set(host, new Map());
  const paths = routes.get(host);
  if (!paths.has(path)) paths.set(path, []);
  paths.get(path).push(pid);
}
for (const [pid, provider] of Object.entries(catalog)) {
  if (defaults[pid]) route(pid, defaults[pid]);
  if (!/^https?:\/\//.test(provider.api)) continue;
  const url = new URL(provider.api);
  if (url.hostname.includes("$")) continue;
  route(pid, url.host, url.pathname.replace(/\/$/, "").replace(/\/v\d+$/, ""));
}
// On a dedicated host the API dialect can also change the path.
for (const paths of routes.values()) {
  if (paths.size === 1 && !paths.has("")) {
    const [ids] = paths.values();
    paths.clear();
    paths.set("", ids);
  }
}
route("opencode-go", "opencode.ai", "/inference/go");
route("opencode-go", "opencode.ai", "/zen/go");
route("opencode", "opencode.ai", "/zen");
route("volcengine-coding-plan", "ark.cn-beijing.volces.com", "/api/agent");
const hosts = Object.fromEntries(
  [...routes].map(([host, paths]) => [
    host,
    [...paths].sort(([a], [b]) => b.length - a.length).map(([path, ids]) => [path, ...ids]),
  ]),
);

const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const shorter = (a, b) => a.length - b.length || byId(a, b);
const shorterList = (a, b) => a.split(",").length - b.split(",").length || byId(a, b);
function vote(entries, field, tie = byId, distinct = false) {
  const counts = new Map();
  const seen = new Set();
  for (const row of entries) {
    const value = row[field];
    if (value == null || value === "") continue;
    if (distinct) {
      // Multiple routes through the same gateway count once per list.
      const key = `${row.pid}/${value}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || tie(a, b))[0];
}

function cleanName(id, name) {
  let n = name?.trim();
  if (!n) return;
  const prefix = n.split(": ")[0];
  if (prefix && prefix.length <= 24 && prefix.split(" ").length <= 3 && n.includes(": "))
    n = n.slice(prefix.length + 2).trim();
  // Strip a server's stale snapshot date only from an undated alias.
  const base = snapshotBase(n.replaceAll(" ", "-"));
  if (base && !id.replace(/\D/g, "").includes(n.slice(base.length).replace(/\D/g, "")))
    return n.slice(0, base.length);
  return n;
}

function entry(pid, id, model) {
  const key = bare(id);
  const canonical = model.canonical_model_id?.includes("/") ? model.canonical_model_id : undefined;
  const options = model.reasoning_options;
  const input = model.modalities?.input;
  const windows = [model.limit?.input, model.limit?.context].filter((n) => n >= 2048);
  const efforts = options
    ?.find((o) => o.type === "effort")
    ?.values?.filter((v) => effortNames.includes(v));
  const toggle = options?.some((o) => o.type === "toggle");
  const budget = options?.some((o) => o.type === "budget_tokens");
  const off =
    (toggle && ["deepseek", "kimi-code-plan-cn", "kimi-code-plan-global"].includes(pid)) ||
    (pid === "opencode-go" && ["deepseek-flash", "deepseek-flash-fast"].includes(model.family));
  return {
    pid,
    id,
    key,
    canonical,
    name: cleanName(key, model.name),
    maker: maker(canonical?.split("/")[0] ?? (makers.includes(pid) ? pid : undefined)),
    family: model.family,
    released: model.release_date,
    contextWindow: windows.length ? Math.min(...windows) : undefined,
    maxOutput: model.limit?.output > 0 ? model.limit.output : undefined,
    tools: model.tool_call,
    images: input?.includes("image"),
    pdf: input?.includes("pdf"),
    reasoning: efforts?.length ? true : model.reasoning,
    toggle,
    budget,
    list: efforts?.join(","),
    efforts,
    off,
  };
}

function newer(a, b) {
  return byId(b.released ?? "", a.released ?? "") || byId(b.id, a.id);
}
function levels(row, siblings) {
  if (row.efforts?.length || !row.reasoning || !row.family || row.budget) return row;
  return (
    siblings.find(
      (x) => x.family === row.family && (!row.released || x.released <= row.released),
    ) ?? row
  );
}
const byProvider = new Map();
const groups = new Map();
const canonical = new Map();
function add(map, id, row) {
  if (!map.has(id)) map.set(id, []);
  map.get(id).push(row);
}
for (const [pid, provider] of Object.entries(catalog)) {
  const entries = Object.keys(provider.models)
    .sort()
    .map((id) => entry(pid, id, provider.models[id]));
  const siblings = entries.filter((x) => x.reasoning && x.efforts?.length).sort(newer);
  byProvider.set(pid, entries);
  for (const x of entries) {
    const from = levels(x, siblings);
    x.borrowed = from.efforts ?? (x.reasoning !== undefined ? [] : undefined);
    x.local =
      from.off && x.borrowed?.length && !x.borrowed.includes("none")
        ? ["none", ...x.borrowed]
        : x.borrowed;
    add(groups, x.key, x);
    if (x.canonical) add(canonical, bare(x.canonical), x);
  }
}
// Never let an alias alter a model that is also listed under its own ID.
for (const [id, entries] of canonical) if (!groups.has(id)) groups.set(id, entries);
const names = new Map();
for (const id of Object.keys(labs).sort(shorter)) {
  const x = entry("", id, labs[id]);
  if (id.includes("/")) x.maker ??= maker(id.split("/")[0]);
  if (!groups.has(x.key)) groups.set(x.key, [x]);
  if (x.name && !names.has(sameModel(id)))
    names.set(
      sameModel(id),
      x.key.includes("latest") ? x.name : x.name.replace(/ \(latest\)$/, ""),
    );
}

// A maker listing a switch alone vetoes a reseller's effort list. A budget
// alone says nothing about effort levels. Never borrow a host-specific off.
const own = new Map();
const newest = new Map();
for (const pid of makers) {
  for (const x of byProvider.get(pid) ?? []) {
    if (x.budget && !x.borrowed?.length) continue;
    if (!own.has(x.key)) own.set(x.key, x);
    if (!x.reasoning || x.budget) continue;
    const shape = versionless(x.key);
    if (!shape) continue;
    const was = newest.get(shape);
    if (!was || x.released > was.released || (x.pid === was.pid && newer(x, was) < 0))
      newest.set(shape, x);
  }
}
const kin = Object.fromEntries([...newest].map(([key, x]) => [key, x.borrowed]));
// Hosts often disagree only about the limits or a single capability. Intern
// these three independent tuples instead of duplicating the whole model.
function pool() {
  const values = [];
  const indices = new Map();
  return {
    values,
    add(tuple) {
      const key = JSON.stringify(tuple);
      if (!indices.has(key)) indices.set(key, values.push(tuple) - 1);
      return indices.get(key);
    },
  };
}
const profiles = pool();
const limits = pool();
const capabilities = pool();
const rows = pool();
function intern(x, efforts) {
  return rows.add([
    profiles.add([x.name, x.maker, x.family, x.released]),
    limits.add([x.contextWindow, x.maxOutput]),
    capabilities.add([x.tools, x.images, x.pdf, x.reasoning, x.toggle, x.budget, efforts]),
  ]);
}
const shared = new Map();
const models = Object.create(null);
const aliases = Object.create(null);
const routers = new Set(["auto", "default", "free"]);
const sorted = [...groups].sort(([a, x], [b, y]) => y.length - x.length || byId(a, b));
for (const [id, entries] of sorted) {
  if (routers.has(id)) continue;
  const official = own.get(id);
  const named = entries.filter((x) => x.name && x.name !== x.id && x.name !== id);
  const info = {
    name:
      (!snapshotBase(id) && names.get(sameModel(id))) ||
      vote(named, "name", shorter) ||
      entries[0].name,
    maker: vote(entries, "maker"),
    family: vote(entries, "family"),
    released: vote(entries, "released"),
    contextWindow: vote(entries, "contextWindow"),
    maxOutput: vote(entries, "maxOutput"),
    tools: vote(entries, "tools"),
    images: vote(entries, "images"),
    pdf: vote(entries, "pdf"),
    reasoning: vote(entries, "reasoning"),
    toggle: vote(entries, "toggle"),
    budget: vote(entries, "budget"),
  };
  const list = vote(entries, "list", shorterList, true);
  const efforts =
    official?.borrowed ?? list?.split(",") ?? (info.reasoning !== undefined ? [] : undefined);
  if (efforts?.length) info.reasoning = true;
  shared.set(id, info);
  models[id] = intern(info, efforts);
  // The most frequently listed spelling wins only for non-exact matches.
  aliases[sameModel(id)] ??= models[id];
}

const providers = Object.create(null);
for (const [pid, entries] of byProvider) {
  const table = Object.create(null);
  providers[pid] = table;
  for (const x of entries) {
    // The routed spelling is authoritative, even when several routes have
    // the same tail. A missing display field can still use the shared vote.
    const common = shared.get(x.key);
    x.maker ??= common?.maker;
    x.family ??= common?.family;
    if (!x.name || x.name === x.id) x.name = common?.name ?? x.name;
    table[x.id.toLowerCase()] = intern(x, x.local);
  }
  for (const x of entries) table[x.key] ??= table[x.id.toLowerCase()];
  for (const x of entries) table[sameModel(x.key)] ??= table[x.key];
  for (const x of entries) {
    if (!x.canonical) continue;
    const id = bare(x.canonical);
    table[id] ??= table[x.id.toLowerCase()];
    // DeepSeek's public alias and the dated canonical name refer to one API.
    const base = snapshotBase(id);
    if (base && pid === x.canonical.split("/")[0]) {
      table[base] ??= table[id];
      table[sameModel(base)] ??= table[base];
    }
  }
}
for (const [key, index] of Object.entries(aliases)) if (index === models[key]) delete aliases[key];
const data = {
  hosts,
  providers,
  models,
  aliases,
  kin,
  rows: rows.values,
  profiles: profiles.values,
  limits: limits.values,
  capabilities: capabilities.values,
};
const json = `${JSON.stringify(data)}\n`;
writeFileSync(output, json);
console.log({
  providers: byProvider.size,
  entries: [...byProvider.values()].flat().length,
  models: Object.keys(models).length,
  rows: rows.values.length,
  bytes: Buffer.byteLength(json),
  gzip: gzipSync(json).length,
});
