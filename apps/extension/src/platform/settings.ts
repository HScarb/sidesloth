// The one place that reads and writes settings (chrome.storage.local, never
// synced). A failed or invalid read is "unreadable", never "not configured",
// so nothing ever overwrites a user's settings with defaults.
import { type ProviderConfig, providerConfigSchema } from "@sidesloth/llm";
import { browser } from "wxt/browser";
import * as z from "zod/mini";

export type Settings = { version: 1; provider: ProviderConfig | null };
export type SettingsRead = { status: "ok"; settings: Settings } | { status: "unreadable" };

export const SETTINGS_KEY = "settings";
const EMPTY: Settings = { version: 1, provider: null };

const settingsSchema: z.ZodMiniType<Settings> = z.object({
  version: z.literal(1),
  provider: z.nullable(providerConfigSchema),
});

export function parseSettings(value: unknown): SettingsRead {
  if (value === undefined) return { status: "ok", settings: EMPTY };
  const parsed = settingsSchema.safeParse(value);
  return parsed.success ? { status: "ok", settings: parsed.data } : { status: "unreadable" };
}

export async function loadSettings(): Promise<SettingsRead> {
  try {
    const stored = await browser.storage.local.get(SETTINGS_KEY);
    return parseSettings(stored[SETTINGS_KEY]);
  } catch {
    return { status: "unreadable" };
  }
}

const originOf = (url: string) => new URL(url).origin;

const capabilitiesSchema = z.record(
  z.string(),
  z.object({ toolCalls: z.boolean(), testedAt: z.number() }),
);
const capabilityKey = (provider: ProviderConfig) =>
  `${originOf(provider.baseURL)}/${provider.mainModel}`;

async function loadCapabilities() {
  try {
    const { capabilities } = await browser.storage.local.get("capabilities");
    return capabilitiesSchema.parse(capabilities === undefined ? {} : capabilities);
  } catch {
    return undefined;
  }
}

/** Unknown is not a negative test: an untested model can still try Agent mode. */
export async function loadToolSupport(provider: ProviderConfig): Promise<boolean | undefined> {
  return (await loadCapabilities())?.[capabilityKey(provider)]?.toolCalls;
}

export async function saveToolSupport(
  provider: ProviderConfig,
  toolCalls: boolean,
): Promise<boolean> {
  const current = await loadCapabilities();
  if (!current) return false;
  try {
    await browser.storage.local.set({
      capabilities: { ...current, [capabilityKey(provider)]: { toolCalls, testedAt: Date.now() } },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Saves what the user entered. If the provider's origin changed but the key
 * field still holds the old key, the key is dropped so it is never sent to
 * the new origin; the user enters it again.
 */
export async function saveProvider(next: ProviderConfig): Promise<{ keyCleared: boolean }> {
  const provider = providerConfigSchema.parse(next);
  const current = await loadSettings();
  const previous = current.status === "ok" ? current.settings.provider : null;
  const moved =
    previous !== null &&
    previous.apiKey !== "" &&
    provider.apiKey === previous.apiKey &&
    originOf(previous.baseURL) !== originOf(provider.baseURL);
  const saved: Settings = { version: 1, provider: moved ? { ...provider, apiKey: "" } : provider };
  await browser.storage.local.set({ [SETTINGS_KEY]: saved });
  return { keyCleared: moved };
}

export async function clearApiKey(): Promise<void> {
  const current = await loadSettings();
  if (current.status !== "ok" || !current.settings.provider) return;
  const saved: Settings = {
    ...current.settings,
    provider: { ...current.settings.provider, apiKey: "" },
  };
  await browser.storage.local.set({ [SETTINGS_KEY]: saved });
}

export function watchSettings(callback: (read: SettingsRead) => void): () => void {
  const changed = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area === "local" && SETTINGS_KEY in changes) {
      callback(parseSettings(changes[SETTINGS_KEY]?.newValue));
    }
  };
  browser.storage.onChanged.addListener(changed);
  return () => browser.storage.onChanged.removeListener(changed);
}

export const providerOrigins = (baseURL: string) => [`${originOf(baseURL)}/*`];

/** Must be the first call in the save button's click handler, before any await. */
export function requestProviderAccess(baseURL: string): Promise<boolean> {
  try {
    return browser.permissions.request({ origins: providerOrigins(baseURL) }).catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}

/** Queries only; a failed query counts as not granted. */
export function hasProviderAccess(baseURL: string): Promise<boolean> {
  return browser.permissions.contains({ origins: providerOrigins(baseURL) }).catch(() => false);
}
