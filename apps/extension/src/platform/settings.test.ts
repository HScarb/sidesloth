import { FetchBlockedError, type ProviderConfig } from "@sidesloth/llm";
import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { createGuardedFetch } from "./guarded-fetch";
import {
  clearApiKey,
  loadSettings,
  loadToolSupport,
  SETTINGS_KEY,
  type SettingsRead,
  saveProvider,
  saveToolSupport,
  watchSettings,
} from "./settings";

const provider: ProviderConfig = {
  kind: "openai-compatible",
  baseURL: "https://one.provider.test/v1",
  apiKey: "sk-test-saved-key",
  mainModel: "main",
  cheapModel: null,
};

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

test("nothing stored reads as not configured; a corrupt or failed read is unreadable", async () => {
  expect(await loadSettings()).toEqual({ status: "ok", settings: { version: 1, provider: null } });
  await fakeBrowser.storage.local.set({ [SETTINGS_KEY]: { version: 1, provider: { baseURL: 5 } } });
  expect(await loadSettings()).toEqual({ status: "unreadable" });
  vi.spyOn(fakeBrowser.storage.local, "get").mockRejectedValue(new Error("disk"));
  expect(await loadSettings()).toEqual({ status: "unreadable" });
});

test("a saved provider reads back as the user entered it", async () => {
  expect(await saveProvider(provider)).toEqual({ keyCleared: false });
  expect(await loadSettings()).toEqual({ status: "ok", settings: { version: 1, provider } });
});

test("moving to another origin with the old key still filled in drops the key", async () => {
  await saveProvider(provider);
  const moved = { ...provider, baseURL: "https://two.provider.test/v1" };
  expect(await saveProvider(moved)).toEqual({ keyCleared: true });
  expect(await loadSettings()).toMatchObject({ settings: { provider: { ...moved, apiKey: "" } } });

  await saveProvider(provider);
  const reentered = { ...moved, apiKey: "sk-test-new-key" };
  expect(await saveProvider(reentered)).toEqual({ keyCleared: false });
  expect(await loadSettings()).toMatchObject({ settings: { provider: reentered } });

  const samePlace = { ...reentered, baseURL: "https://two.provider.test/v2", mainModel: "other" };
  expect(await saveProvider(samePlace)).toEqual({ keyCleared: false });
  expect(await loadSettings()).toMatchObject({ settings: { provider: samePlace } });
});

test("clearing the key keeps everything else, and does nothing when unreadable", async () => {
  await saveProvider(provider);
  await clearApiKey();
  expect(await loadSettings()).toMatchObject({
    settings: { provider: { ...provider, apiKey: "" } },
  });
  await fakeBrowser.storage.local.set({ [SETTINGS_KEY]: "garbage" });
  await clearApiKey();
  expect((await fakeBrowser.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY]).toBe("garbage");
});

test("tool support is scoped by origin and main model, never by key or path", async () => {
  await saveProvider(provider);
  expect(await loadToolSupport(provider)).toBeUndefined();
  await saveToolSupport(provider, false);
  expect(
    await loadToolSupport({ ...provider, baseURL: "https://one.provider.test/new", apiKey: "" }),
  ).toBe(false);
  expect(
    await loadToolSupport({ ...provider, baseURL: "https://other.provider.test/v1" }),
  ).toBeUndefined();
  const other = { ...provider, mainModel: "different" };
  expect(await loadToolSupport(other)).toBeUndefined();
  await saveToolSupport(other, true);
  expect(await loadToolSupport(other)).toBe(true);
  expect(await loadToolSupport(provider)).toBe(false);
  const { capabilities } = await fakeBrowser.storage.local.get("capabilities");
  expect(Object.values(capabilities as Record<string, unknown>)).toEqual(
    expect.arrayContaining([
      { toolCalls: true, testedAt: expect.any(Number) },
      { toolCalls: false, testedAt: expect.any(Number) },
    ]),
  );
  expect(JSON.stringify(capabilities)).not.toContain(provider.apiKey);
  expect(await loadSettings()).toMatchObject({ settings: { provider } });
});

test("unreadable capabilities stay unknown and are never overwritten", async () => {
  await fakeBrowser.storage.local.set({ capabilities: "invalid" });
  expect(await loadToolSupport(provider)).toBeUndefined();
  expect(await saveToolSupport(provider, false)).toBe(false);
  expect(await fakeBrowser.storage.local.get("capabilities")).toEqual({ capabilities: "invalid" });
  vi.spyOn(fakeBrowser.storage.local, "get").mockRejectedValue(new Error("read failed"));
  expect(await loadToolSupport(provider)).toBeUndefined();
  expect(await saveToolSupport(provider, true)).toBe(false);
});

test("watchers hear saves until they unsubscribe", async () => {
  const heard: SettingsRead[] = [];
  const stop = watchSettings((read) => heard.push(read));
  await saveProvider(provider);
  stop();
  await clearApiKey();
  expect(heard).toEqual([{ status: "ok", settings: { version: 1, provider } }]);
});

const ok = (p: ProviderConfig | null): SettingsRead => ({
  status: "ok",
  settings: { version: 1, provider: p },
});

test("the guarded fetch sends only to the granted provider origin, without following redirects", async () => {
  const send = vi.fn(async () => new Response("ok"));
  const contains = vi.spyOn(fakeBrowser.permissions, "contains").mockResolvedValue(true as never);
  const guarded = createGuardedFetch(() => ok(provider), send as typeof fetch);
  await guarded("https://one.provider.test/v1/chat/completions", { method: "POST" });
  expect(contains).toHaveBeenCalledWith({ origins: ["https://one.provider.test/*"] });
  expect(send).toHaveBeenCalledWith("https://one.provider.test/v1/chat/completions", {
    method: "POST",
    redirect: "error",
  });
});

test("the worker rechecks the saved origin before each attempt", async () => {
  const send = vi.fn(async () => new Response("ok"));
  vi.spyOn(fakeBrowser.permissions, "contains").mockResolvedValue(true as never);
  const guarded = createGuardedFetch(loadSettings, send as typeof fetch);
  const url = "https://one.provider.test/v1/chat/completions";
  await saveProvider(provider);
  await guarded(url);
  await saveProvider({ ...provider, baseURL: "https://two.provider.test/v1" });
  await expect(guarded(url)).rejects.toBeInstanceOf(FetchBlockedError);
  expect(send).toHaveBeenCalledTimes(1);
});

test("the guarded fetch refuses before sending: no provider, other origin, not granted, unknown grant", async () => {
  const send = vi.fn(async () => new Response("ok"));
  const contains = vi.spyOn(fakeBrowser.permissions, "contains");
  const url = "https://one.provider.test/v1/chat/completions";
  const cases: [() => SettingsRead, string, () => void][] = [
    [() => ok(null), url, () => contains.mockResolvedValue(true as never)],
    [() => ({ status: "unreadable" }), url, () => contains.mockResolvedValue(true as never)],
    [
      () => ok(provider),
      "https://evil.test/v1/chat/completions",
      () => contains.mockResolvedValue(true as never),
    ],
    [() => ok(provider), url, () => contains.mockResolvedValue(false as never)],
    [() => ok(provider), url, () => contains.mockRejectedValue(new Error("unknown"))],
  ];
  for (const [settings, target, arrange] of cases) {
    arrange();
    await expect(createGuardedFetch(settings, send as typeof fetch)(target)).rejects.toBeInstanceOf(
      FetchBlockedError,
    );
  }
  expect(send).not.toHaveBeenCalled();
});
