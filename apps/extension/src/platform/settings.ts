// The one place that reads and writes model settings (chrome.storage.local,
// never synced). Three keys: providers (written only by the options page, as
// a whole), model-choice (the model in use and reasoning efforts, written by
// the panel and the options page) and provider-status (test results, written
// by the options page through a queue). A failed or invalid read is
// "unreadable", never "not configured", so nothing overwrites a user's
// settings with defaults.
import {
  CHOICE_KEY,
  EMPTY_CHOICE,
  EMPTY_SETTINGS,
  LEGACY_KEYS,
  type ModelChoice,
  modelChoiceSchema,
  PROVIDERS_KEY,
  type ProviderSettings,
  type ProviderStatus,
  providerOrigins,
  providerSettingsSchema,
  providerStatusSchema,
  resolveTarget,
  STATUS_KEY,
  type Target,
} from "@sidesloth/llm/settings";
import { browser } from "wxt/browser";
import type * as z from "zod/mini";
import { loadModelFacts, withFacts, withModelFacts } from "./model-facts";

export type Read<T> = { status: "ok"; value: T } | { status: "unreadable" };
export type ModelsRead =
  | { status: "ok"; settings: ProviderSettings; choice: ModelChoice; results: ProviderStatus }
  | { status: "unreadable" };

function parse<T>(schema: z.ZodMiniType<T>, value: unknown, empty: T): Read<T> {
  if (value === undefined) return { status: "ok", value: empty };
  const parsed = schema.safeParse(value);
  return parsed.success ? { status: "ok", value: parsed.data } : { status: "unreadable" };
}

export const parseProviders = (value: unknown) =>
  parse(providerSettingsSchema, value, EMPTY_SETTINGS);
export const parseChoice = (value: unknown) => parse(modelChoiceSchema, value, EMPTY_CHOICE);
// A damaged status only loses test results: it never blocks using a model.
export const parseStatus = (value: unknown): ProviderStatus => {
  const read = parse(providerStatusSchema, value, {});
  return read.status === "ok" ? read.value : {};
};

async function get(keys: string[]): Promise<Record<string, unknown> | null> {
  try {
    return await browser.storage.local.get(keys);
  } catch {
    return null;
  }
}

export async function loadProviders(): Promise<Read<ProviderSettings>> {
  const stored = await get([PROVIDERS_KEY]);
  return stored ? parseProviders(stored[PROVIDERS_KEY]) : { status: "unreadable" };
}

export async function loadChoice(): Promise<Read<ModelChoice>> {
  const stored = await get([CHOICE_KEY]);
  return stored ? parseChoice(stored[CHOICE_KEY]) : { status: "unreadable" };
}

export async function loadStatus(): Promise<ProviderStatus> {
  const stored = await get([STATUS_KEY]);
  return parseStatus(stored?.[STATUS_KEY]);
}

async function readModels(): Promise<ModelsRead> {
  const stored = await get([PROVIDERS_KEY, CHOICE_KEY, STATUS_KEY]);
  if (!stored) return { status: "unreadable" };
  const settings = parseProviders(stored[PROVIDERS_KEY]);
  const choice = parseChoice(stored[CHOICE_KEY]);
  if (settings.status !== "ok" || choice.status !== "ok") return { status: "unreadable" };
  return {
    status: "ok",
    settings: settings.value,
    choice: choice.value,
    results: parseStatus(stored[STATUS_KEY]),
  };
}

/** The panel needs every enabled model, the background only the selected one. */
export async function loadModels(): Promise<ModelsRead> {
  const read = await readModels();
  if (
    read.status !== "ok" ||
    !read.settings.providers.some((p) => p.enabled && p.models.some((m) => m.enabled))
  )
    return read;
  await loadModelFacts();
  return { ...read, settings: withModelFacts(read.settings) };
}

export type TargetRead = { status: "ok"; target: Target | null } | { status: "unreadable" };

/** The model the background answers with. */
export async function loadTarget(): Promise<TargetRead> {
  const read = await readModels();
  if (read.status !== "ok") return read;
  if (!read.choice.selected) return { status: "ok", target: null };
  await loadModelFacts();
  return { status: "ok", target: resolveTarget(read.settings, read.choice, withFacts) };
}

/** The options page saves the whole provider list at once. */
export async function saveProviders(settings: ProviderSettings): Promise<void> {
  await browser.storage.local.set({ [PROVIDERS_KEY]: providerSettingsSchema.parse(settings) });
}

/**
 * Changes take effect at once and never pass through the options page's save
 * bar. Each write reads the latest value, so the panel and the options page
 * never undo each other's other entries.
 */
let choiceQueue: Promise<unknown> = Promise.resolve();
export function updateChoice(change: (choice: ModelChoice) => ModelChoice): Promise<boolean> {
  const next = choiceQueue.then(async () => {
    const current = await loadChoice();
    if (current.status !== "ok") return false;
    await browser.storage.local.set({
      [CHOICE_KEY]: modelChoiceSchema.parse(change(current.value)),
    });
    return true;
  });
  choiceQueue = next.catch(() => undefined);
  return next.catch(() => false);
}

/** Test results from concurrent tests each change only their own entry. */
let statusQueue: Promise<unknown> = Promise.resolve();
export function updateStatus(change: (status: ProviderStatus) => ProviderStatus): Promise<void> {
  const next = statusQueue.then(async () => {
    const current = await loadStatus();
    await browser.storage.local.set({ [STATUS_KEY]: providerStatusSchema.parse(change(current)) });
  });
  statusQueue = next.catch(() => undefined);
  return next;
}

/** The old single-provider keys are dropped, not migrated: the user configures again. */
export function removeLegacySettings(): Promise<void> {
  return browser.storage.local.remove(LEGACY_KEYS).catch(() => undefined);
}

export const MODEL_KEYS = [PROVIDERS_KEY, CHOICE_KEY, STATUS_KEY];

export function watchModels(callback: (keys: string[]) => void): () => void {
  const changed = (changes: Record<string, unknown>, area: string) => {
    if (area !== "local") return;
    const keys = MODEL_KEYS.filter((key) => key in changes);
    if (keys.length) callback(keys);
  };
  browser.storage.onChanged.addListener(changed);
  return () => browser.storage.onChanged.removeListener(changed);
}

const patterns = (origins: readonly string[]) => origins.map((origin) => `${origin}/*`);

/** Must be the first call in a click handler, before any await. */
export function requestOrigins(origins: readonly string[]): Promise<boolean> {
  if (!origins.length) return Promise.resolve(true);
  try {
    return browser.permissions.request({ origins: patterns(origins) }).catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}

/** Queries only; a failed query counts as not granted. */
export function hasOrigin(origin: string): Promise<boolean> {
  return browser.permissions.contains({ origins: patterns([origin]) }).catch(() => false);
}

export { providerOrigins };
