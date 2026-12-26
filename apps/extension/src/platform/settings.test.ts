import {
  CHOICE_KEY,
  defaultPrefs,
  FetchBlockedError,
  PROVIDERS_KEY,
  type Provider,
  type ProviderSettings,
  STATUS_KEY,
} from "@sidesloth/llm";
import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import background from "../../entrypoints/background";
import { createGuardedFetch } from "./guarded-fetch";
import {
  loadModels,
  loadTarget,
  saveProviders,
  updateChoice,
  updateStatus,
  watchModels,
} from "./settings";

const ID = "6b1f8c1e-1f7a-4b9e-9c51-0f2f6a6e2a11";
const provider: Provider = {
  id: ID,
  name: "One",
  enabled: true,
  protocol: "chat",
  endpoints: { chat: "https://one.provider.test/v1", anthropic: "https://two.provider.test/v1" },
  keys: [{ id: "k1", label: "main", key: "sk-test-saved-key", enabled: true }],
  headers: [],
  models: [
    {
      id: "vendor/main",
      enabled: true,
      source: "list",
      listed: true,
      info: {},
      prefs: defaultPrefs(),
    },
  ],
  fetchedAt: null,
};
const settings: ProviderSettings = { version: 2, providers: [provider] };

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

test("nothing stored reads as no model; a corrupt or failed read is unreadable, never defaults", async () => {
  expect(await loadTarget()).toEqual({ status: "ok", target: null });
  await fakeBrowser.storage.local.set({ [PROVIDERS_KEY]: { version: 2, providers: [{ id: 5 }] } });
  expect(await loadModels()).toEqual({ status: "unreadable" });
  expect(await loadTarget()).toEqual({ status: "unreadable" });
  await fakeBrowser.storage.local.set({ [PROVIDERS_KEY]: settings, [CHOICE_KEY]: "bad" });
  expect(await loadTarget()).toEqual({ status: "unreadable" });
  vi.spyOn(fakeBrowser.storage.local, "get").mockRejectedValue(new Error("disk"));
  expect(await loadModels()).toEqual({ status: "unreadable" });
});

test("the selected model resolves with its effort; a damaged status only loses test results", async () => {
  await saveProviders(settings);
  await updateChoice(() => ({
    selected: { provider: ID, model: "vendor/main" },
    effort: { [`${ID}/vendor/main`]: "medium" },
  }));
  await fakeBrowser.storage.local.set({ [STATUS_KEY]: { broken: true } });
  expect(await loadTarget()).toMatchObject({
    status: "ok",
    target: { model: { id: "vendor/main" }, protocol: "chat", effort: "medium" },
  });
  expect(await loadModels()).toMatchObject({ status: "ok", results: {} });
});

test("a choice change keeps the other entries, even when two arrive together", async () => {
  await saveProviders(settings);
  await Promise.all([
    updateChoice((c) => ({ ...c, selected: { provider: ID, model: "vendor/main" } })),
    updateChoice((c) => ({ ...c, effort: { ...c.effort, [`${ID}/vendor/main`]: "high" } })),
  ]);
  expect((await fakeBrowser.storage.local.get(CHOICE_KEY))[CHOICE_KEY]).toEqual({
    selected: { provider: ID, model: "vendor/main" },
    effort: { [`${ID}/vendor/main`]: "high" },
  });
});

test("concurrent test results each land in provider-status", async () => {
  const result = (ms: number) => ({ ok: true, ms, testedAt: 1 });
  await Promise.all(
    ["a", "b", "c"].map((model, i) =>
      updateStatus((status) => {
        const entry = status[ID] ?? { keys: {}, models: {} };
        return { ...status, [ID]: { ...entry, models: { ...entry.models, [model]: result(i) } } };
      }),
    ),
  );
  const stored = (await fakeBrowser.storage.local.get(STATUS_KEY))[STATUS_KEY] as Record<
    string,
    { models: object }
  >;
  expect(Object.keys(stored[ID]?.models ?? {}).sort()).toEqual(["a", "b", "c"]);
});

test("an invalid provider list is never written", async () => {
  await expect(
    saveProviders({ version: 2, providers: [{ ...provider, protocol: "gemini" }] }),
  ).rejects.toThrow();
  expect(await fakeBrowser.storage.local.get(PROVIDERS_KEY)).toEqual({});
});

test("watchers hear the three keys until they unsubscribe", async () => {
  const heard: string[][] = [];
  const stop = watchModels((keys) => heard.push(keys));
  await saveProviders(settings);
  await fakeBrowser.storage.local.set({ unrelated: 1 });
  await updateChoice((c) => c);
  stop();
  await updateStatus((s) => s);
  expect(heard).toEqual([[PROVIDERS_KEY], [CHOICE_KEY]]);
});

test("install and update delete the old single-provider keys", async () => {
  await fakeBrowser.storage.local.set({ settings: { version: 1 }, capabilities: {}, keep: 1 });
  vi.spyOn(fakeBrowser.storage.local, "setAccessLevel").mockResolvedValue(undefined);
  vi.spyOn(fakeBrowser.sidePanel, "setPanelBehavior").mockResolvedValue(undefined);
  vi.spyOn(fakeBrowser.permissions.onRemoved, "addListener").mockImplementation(() => {});
  vi.spyOn(fakeBrowser.permissions.onAdded, "addListener").mockImplementation(() => {});
  vi.spyOn(fakeBrowser.runtime.onConnect, "addListener").mockImplementation(() => {});
  Object.assign(fakeBrowser.scripting, {
    getRegisteredContentScripts: vi.fn(async () => []),
    registerContentScripts: vi.fn(async () => undefined),
  });
  vi.spyOn(fakeBrowser.contextMenus.onClicked, "addListener").mockImplementation(() => {});
  vi.spyOn(fakeBrowser.contextMenus, "removeAll").mockImplementation(async () => undefined);
  background.main();
  await fakeBrowser.runtime.onInstalled.trigger({ reason: "update" } as never);
  await vi.waitFor(async () =>
    expect(await fakeBrowser.storage.local.get(null)).toEqual({ keep: 1 }),
  );
});

const origins = ["https://one.provider.test", "https://two.provider.test"];

test("the guarded fetch sends only to this provider's granted origins, without following redirects", async () => {
  const send = vi.fn(async () => new Response("ok"));
  const contains = vi.spyOn(fakeBrowser.permissions, "contains").mockResolvedValue(true as never);
  const guarded = createGuardedFetch(() => origins, send as typeof fetch);
  await guarded("https://two.provider.test/v1/messages", { method: "POST" });
  expect(contains).toHaveBeenCalledWith({ origins: ["https://two.provider.test/*"] });
  expect(send).toHaveBeenCalledWith("https://two.provider.test/v1/messages", {
    method: "POST",
    redirect: "error",
  });
});

test("the guarded fetch refuses before sending: other origin, not granted, unknown grant", async () => {
  const send = vi.fn(async () => new Response("ok"));
  const contains = vi.spyOn(fakeBrowser.permissions, "contains");
  const url = "https://one.provider.test/v1/chat/completions";
  const cases: [readonly string[], string, () => void][] = [
    [[], url, () => contains.mockResolvedValue(true as never)],
    [
      origins,
      "https://evil.test/v1/chat/completions",
      () => contains.mockResolvedValue(true as never),
    ],
    [origins, url, () => contains.mockResolvedValue(false as never)],
    [origins, url, () => contains.mockRejectedValue(new Error("unknown"))],
  ];
  for (const [allowed, target, arrange] of cases) {
    arrange();
    await expect(
      createGuardedFetch(() => allowed, send as typeof fetch)(target),
    ).rejects.toBeInstanceOf(FetchBlockedError);
  }
  expect(send).not.toHaveBeenCalled();
});
