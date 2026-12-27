// Ported from magpie's internal/catalog (samemodel.go, dated.go, lookupBy,
// Decorate) and internal/provider (borrowedEffortsNow), https://github.com/yetone/magpie.
// MIT License, Copyright (c) 2026 yetone. See THIRD_PARTY_NOTICES.md.
import type { ModelInfo } from "./settings";

// Shared with the offline generator (Node 24 strips the type-only import).
export function bare(id: string) {
  return id
    .slice(id.lastIndexOf("/") + 1)
    .trim()
    .toLowerCase();
}

export function sameModel(id: string) {
  const key = bare(id)
    .replace(/[\s_-]+/gu, "-")
    .replace(/^-|-$/g, "")
    .replace(/(\d)[.p](?=\d)/g, "$1-");
  return /[-@](?:\d{6}|\d{8})$/.test(key) ? (snapshotBase(key) ?? key) : key;
}

/** Keep exact snapshots distinct. Only fall back for plausible vendor dates. */
export function snapshotBase(id: string) {
  const match = /[-@](20\d\d-\d\d-\d\d|20\d{6}|(?:2[3-9]|3\d)\d{4}|\d{4})$/.exec(id);
  if (!match?.index) return;
  const date = match[0].slice(1).replaceAll("-", "");
  const day = date.padStart(8, "2024"); // MMDD can include Feb 29.
  const iso = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`;
  const time = Date.parse(iso);
  if (Number.isFinite(time) && new Date(time).toISOString().startsWith(iso))
    return id.slice(0, match.index);
}

/** Borrow levels, never modalities or limits, across a change of version. */
export function versionless(id: string) {
  const key = id.replace(/(^|-)v?\d{1,2}(?:\.\d+)*(?=-|$)/g, "$1#");
  return key !== id && /[a-z]/.test(key) ? key : undefined;
}

export const effortNames = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

function get(table: unknown, key: string): unknown {
  if (table && typeof table === "object" && Object.hasOwn(table, key))
    return (table as Record<string, unknown>)[key];
}

function levels(value: unknown): ModelInfo["efforts"] {
  return Array.isArray(value) && value.every((v) => effortNames.includes(v))
    ? [...value]
    : undefined;
}

function tuple(data: unknown, field: string, index: unknown): unknown[] | undefined {
  const values = get(data, field);
  if (Array.isArray(values) && typeof index === "number" && Array.isArray(values[index]))
    return values[index];
}

// Check just the selected tuple from the packaged asset, not thousands of
// entries on every panel load. Return fresh objects, including effort arrays.
function facts(data: unknown, index: unknown): ModelInfo | undefined {
  const row = tuple(data, "rows", index);
  if (!row) return;
  const profile = tuple(data, "profiles", row[0]);
  const limits = tuple(data, "limits", row[1]);
  const capabilities = tuple(data, "capabilities", row[2]);
  if (!profile || !limits || !capabilities) return;
  const [name, maker, family, released] = profile;
  const [contextWindow, maxOutput] = limits;
  const [tools, images, pdf, reasoning, toggle, budget, efforts] = capabilities;
  return {
    ...(typeof name === "string" && { name }),
    ...(typeof maker === "string" && { maker }),
    ...(typeof family === "string" && { family }),
    ...(typeof released === "string" && { released }),
    ...(typeof contextWindow === "number" &&
      Number.isSafeInteger(contextWindow) &&
      contextWindow >= 2048 && { contextWindow }),
    ...(typeof maxOutput === "number" &&
      Number.isSafeInteger(maxOutput) &&
      maxOutput > 0 && { maxOutput }),
    ...(typeof tools === "boolean" && { tools }),
    ...(typeof images === "boolean" && { images }),
    ...(typeof pdf === "boolean" && { pdf }),
    ...(typeof reasoning === "boolean" && { reasoning }),
    ...(typeof toggle === "boolean" && { toggle }),
    ...(typeof budget === "boolean" && { budget }),
    ...(Array.isArray(efforts) && { efforts: levels(efforts) }),
  };
}

function providerIds(hosts: unknown, endpoint: string) {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return [];
  }
  const routes = get(hosts, url.host);
  if (!Array.isArray(routes)) {
    // Tenant- and region-specific endpoints have no single API in the snapshot.
    const host = url.hostname;
    if (host.endsWith(".openai.azure.com")) return ["azure"];
    if (host.endsWith(".cognitiveservices.azure.com")) return ["azure-cognitive-services"];
    if (/^bedrock(?:-runtime|-mantle)?\.[\w-]+\.amazonaws\.com(?:\.cn)?$/.test(host))
      return ["amazon-bedrock"];
    if (/^[\w-]+-aiplatform\.googleapis\.com$/.test(host))
      return ["google-vertex", "google-vertex-anthropic"];
    if (host.endsWith(".snowflakecomputing.com")) return ["snowflake-cortex"];
    if (host.endsWith(".cloud.databricks.com") || host.endsWith(".azuredatabricks.net"))
      return ["databricks"];
    return [];
  }
  // Longest matching path first: e.g. Ark's coding plan and metered API.
  for (const route of routes) {
    if (!Array.isArray(route)) continue;
    const [path, ...ids] = route;
    if (typeof path === "string" && (url.pathname === path || url.pathname.startsWith(`${path}/`)))
      return ids.filter((id): id is string => typeof id === "string");
  }
  return [];
}

function untagged(id: string) {
  // An attached [fast] can be a variant. Only a separated [...] is a tag.
  return id
    .replace(/^(?:\[[^\]]+\]|\([^)]*\)|【[^】]+】|（[^）]+）|「[^」]+」)[\s._·-]*/u, "")
    .replace(/(?: \[[^\]]+\]|\([^)]*\)|【[^】]+】|（[^）]+）|「[^」]+」)$/u, "")
    .trim();
}

/** Look up facts only. Never replace the id sent to the user's provider. */
export function createModelCatalog(data: unknown): (id: string, endpoint: string) => ModelInfo {
  const rows = get(data, "rows");
  if (!Array.isArray(rows)) return () => ({});
  const providers = get(data, "providers");
  const hosts = get(data, "hosts");
  const models = get(data, "models");
  const aliases = get(data, "aliases");
  const kin = get(data, "kin");
  let lastEndpoint: string | undefined;
  let tables: unknown[] = [];

  function local(key: string) {
    for (const table of tables) {
      const index = get(table, key);
      if (typeof index === "number") return index;
    }
  }

  function known(id: string) {
    const direct = local(id);
    if (direct !== undefined) return facts(data, direct);
    const exact = get(models, id);
    if (exact !== undefined && !tables.length) return facts(data, exact);
    const key = sameModel(id);
    const index = local(key) ?? exact ?? get(aliases, key) ?? get(models, key);
    const base = snapshotBase(id);
    if (!base || exact !== undefined) return facts(data, index);
    const normalized = sameModel(base);
    const match = facts(
      data,
      index ??
        local(base) ??
        local(normalized) ??
        get(models, base) ??
        get(aliases, normalized) ??
        get(models, normalized),
    );
    // A new snapshot can borrow capabilities, but not an older release date.
    if (match) {
      delete match.released;
      const date = id.slice(base.length + 1);
      if (match.name && !match.name.includes(date)) match.name += ` ${date}`;
    }
    return match;
  }

  return (id, endpoint) => {
    if (endpoint !== lastEndpoint) {
      lastEndpoint = endpoint;
      tables = providerIds(hosts, endpoint).map((pid) => get(providers, pid));
    }
    const full = id.trim().toLowerCase();
    const b = bare(full);
    if (!b) return {};
    const exact = (full !== b && tables.length && facts(data, local(full))) || known(b);
    if (exact) return exact;
    const mark = /\[(\d+(?:\.\d+)?)([km])\]$/.exec(b);
    let key = mark ? b.slice(0, mark.index) : b;
    key = untagged(key)
      .replace(/^(?:global|us|us-gov|eu|apac|jp|au|ca|in)\.(?=[^.]+\.)/, "")
      .replace(/:.*$/, "");
    let match = known(key);
    if (!match) {
      // One alphabetic channel word, and only in front of a known, versioned id.
      const rest = key.replace(/^[a-z]{2,24}-/, "");
      // A digit inside a word (e2e) isn't a version like gpt-4o or qwen3.8.
      if (rest !== key && /(?:^|[-_.])v?\d|\d(?:$|[-_.])/.test(rest)) match = known(rest);
    }
    if (match) {
      if (mark) {
        const window = Math.floor(Number(mark[1]) * (mark[2] === "k" ? 1000 : 1000000));
        if (!Number.isSafeInteger(window) || window < 2048) return {};
        match.contextWindow = window;
        if (match.name) match.name += ` ${id.trim().slice(-mark[0].length)}`;
      }
      return match;
    }
    const shape = versionless(key);
    let efforts = shape ? levels(get(kin, shape)) : undefined;
    if (!efforts && !key.endsWith("-pro-max")) {
      const base = key.replace(/-(minimal|low|medium|high|xhigh|max|thinking|fast)$/, "");
      if (base !== key) {
        const model = known(base);
        if (model?.reasoning) efforts = model.efforts;
      }
    }
    return efforts ? { reasoning: true, efforts } : {};
  };
}
