// What the options page decides without a browser: comparing a fresh model
// list with the saved one, whether the draft may be saved, and which
// model-choice and provider-status entries are left over after a save.
import {
  defaultPrefs,
  type ListedModel,
  type Model,
  type ModelChoice,
  PROTOCOLS,
  type Provider,
  type ProviderSettings,
  type ProviderStatus,
  parseEffortKey,
  parseExtraBody,
} from "@sidesloth/llm";

export function newProvider(id: string): Provider {
  return {
    id,
    name: "",
    enabled: true,
    protocol: "chat",
    endpoints: {},
    keys: [],
    headers: [],
    models: [],
    fetchedAt: null,
  };
}

export function newModel(id: string, source: Model["source"], listed?: ListedModel): Model {
  return {
    id,
    enabled: source === "manual",
    source,
    listed: source === "list",
    info: infoOf(listed),
    prefs: defaultPrefs(),
  };
}

function infoOf(listed: ListedModel | undefined): Model["info"] {
  if (!listed) return {};
  return {
    ...(listed.contextWindow !== undefined && { contextWindow: listed.contextWindow }),
    ...(listed.reasoning !== undefined && { reasoning: listed.reasoning }),
  };
}

export type Merged = { models: Model[]; added: string[]; dropped: number };

/**
 * A fresh list against the saved models: new ones are added (not enabled),
 * listed ones take the list's info, missing ones that are enabled stay with
 * listed false, missing ones that are not enabled go. Manual models are left alone.
 */
export function mergeListed(models: readonly Model[], listed: readonly ListedModel[]): Merged {
  const byId = new Map(listed.map((m) => [m.id, m]));
  const known = new Set(models.map((m) => m.id));
  let dropped = 0;
  const kept: Model[] = [];
  for (const model of models) {
    if (model.source === "manual") {
      kept.push(model);
      continue;
    }
    const entry = byId.get(model.id);
    if (entry) {
      kept.push({ ...model, listed: true, info: infoOf(entry) });
      continue;
    }
    if (model.listed) dropped += 1;
    if (model.enabled) kept.push({ ...model, listed: false });
  }
  const added = listed.filter((m) => !known.has(m.id));
  return {
    models: [...kept, ...added.map((m) => newModel(m.id, "list", m))],
    added: added.map((m) => m.id),
    dropped,
  };
}

export type SaveProblem =
  | { kind: "name"; provider: string }
  | { kind: "endpoint"; provider: string }
  | { kind: "header"; provider: string; header: string }
  | { kind: "extra-body"; provider: string; model: string };

/** The draft as it would be written: empty header rows dropped, names trimmed. */
export function normalize(settings: ProviderSettings): ProviderSettings {
  return {
    version: 2,
    providers: settings.providers.map((p) => {
      const configured = PROTOCOLS.filter((protocol) => p.endpoints[protocol]);
      const protocol = p.endpoints[p.protocol] || !configured[0] ? p.protocol : configured[0];
      return {
        ...p,
        name: p.name.trim(),
        protocol,
        headers: p.headers
          .map((h) => ({ name: h.name.trim(), value: h.value }))
          .filter((h) => h.name || h.value),
      };
    }),
  };
}

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** The first reason the normalized draft cannot be saved, or null. */
export function saveProblem(settings: ProviderSettings): SaveProblem | null {
  for (const p of settings.providers) {
    if (!p.name.trim()) return { kind: "name", provider: p.id };
    if (!p.endpoints[p.protocol]) return { kind: "endpoint", provider: p.id };
    const header = p.headers.find((h) => !HEADER_NAME.test(h.name));
    if (header) return { kind: "header", provider: p.id, header: header.name };
    const bad = p.models.find((m) => parseExtraBody(m.prefs.extraBody) === null);
    if (bad) return { kind: "extra-body", provider: p.id, model: bad.id };
  }
  return null;
}

function modelIds(settings: ProviderSettings) {
  return new Map(settings.providers.map((p) => [p.id, new Set(p.models.map((m) => m.id))]));
}

/** Drops the selection and efforts of providers and models that no longer exist. */
export function cleanChoice(choice: ModelChoice, settings: ProviderSettings): ModelChoice {
  const ids = modelIds(settings);
  const exists = (provider: string, model: string) => ids.get(provider)?.has(model) ?? false;
  const selected =
    choice.selected && exists(choice.selected.provider, choice.selected.model)
      ? choice.selected
      : null;
  const effort = Object.fromEntries(
    Object.entries(choice.effort).filter(([key]) => {
      const ref = parseEffortKey(key);
      return ref !== null && exists(ref.provider, ref.model);
    }),
  );
  return { selected, effort };
}

/** Drops test results of providers, keys and models that no longer exist. */
export function cleanStatus(status: ProviderStatus, settings: ProviderSettings): ProviderStatus {
  const next: ProviderStatus = {};
  for (const p of settings.providers) {
    const entry = status[p.id];
    if (!entry) continue;
    const keys = new Set(p.keys.map((k) => k.id));
    const models = new Set(p.models.map((m) => m.id));
    next[p.id] = {
      keys: Object.fromEntries(Object.entries(entry.keys).filter(([id]) => keys.has(id))),
      models: Object.fromEntries(Object.entries(entry.models).filter(([id]) => models.has(id))),
    };
  }
  return next;
}

/** Runs task over items at most `width` at a time, in order of starting. */
export async function inGroups<T>(
  items: readonly T[],
  width: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await task(item);
  };
  await Promise.all(Array.from({ length: Math.min(width, queue.length) }, worker));
}

export function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

export function lastFour(key: string) {
  return key.slice(-4);
}
