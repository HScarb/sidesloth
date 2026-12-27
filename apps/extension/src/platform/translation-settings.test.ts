import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import {
  loadTranslationSettings,
  TRANSLATION_KEY,
  updateTranslationSettings,
  watchTranslationSettings,
} from "./translation-settings";

const defaults = { model: "follow", language: "answer", concurrency: 2 };
const fixed = { provider: "work", model: "vendor/pro" };
const local = fakeBrowser.storage.local;

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

test("only a missing key means follow; concurrent edits merge with the latest stored choice", async () => {
  expect(await loadTranslationSettings()).toEqual(defaults);
  expect(await local.get(TRANSLATION_KEY)).toEqual({});
  await Promise.all([
    updateTranslationSettings({ model: fixed }),
    updateTranslationSettings({ language: "zh-TW" }),
    updateTranslationSettings({ concurrency: 32 }),
  ]);
  expect(await loadTranslationSettings()).toEqual({
    model: fixed,
    language: "zh-TW",
    concurrency: 32,
  });
  expect(await updateTranslationSettings({ concurrency: 1 })).toBe(true);
  expect(await local.get(TRANSLATION_KEY)).toEqual({
    "translation-settings": { model: fixed, language: "zh-TW", concurrency: 1 },
  });
});

test("unreadable or damaged translation settings never select another recipient or get overwritten", async () => {
  for (const damaged of [
    {},
    { ...defaults, model: { provider: "", model: "m" } },
    { ...defaults, model: { provider: "p", model: " " } },
    { ...defaults, language: "question" },
    { ...defaults, concurrency: "2" },
    { ...defaults, concurrency: 33 },
  ]) {
    await local.set({ [TRANSLATION_KEY]: damaged });
    expect(await loadTranslationSettings()).toBeNull();
    expect(await updateTranslationSettings({ concurrency: 3 })).toBe(false);
    expect((await local.get(TRANSLATION_KEY))[TRANSLATION_KEY]).toEqual(damaged);
  }
  await local.set({ [TRANSLATION_KEY]: { ...defaults, model: fixed } });
  // fake-browser treats a stored null as removal; Chrome can return it as a value.
  const get = vi
    .spyOn(local as { get(key: string): Promise<Record<string, unknown>> }, "get")
    .mockResolvedValueOnce({ [TRANSLATION_KEY]: null })
    .mockRejectedValue(new Error("unreadable"));
  expect(await loadTranslationSettings()).toBeNull();
  expect(await loadTranslationSettings()).toBeNull();
  expect(await updateTranslationSettings({ language: "ja" })).toBe(false);
  get.mockRestore();
  expect(await loadTranslationSettings()).toEqual({ ...defaults, model: fixed });
});

test("invalid limits and failed writes leave saved settings intact and do not block the queue", async () => {
  await updateTranslationSettings({ model: fixed });
  for (const concurrency of [0, -1, 33, 1.5, NaN, Infinity]) {
    expect(await updateTranslationSettings({ concurrency })).toBe(false);
  }
  vi.spyOn(local, "set").mockRejectedValueOnce(new Error("quota"));
  expect(await updateTranslationSettings({ model: "follow" })).toBe(false);
  expect(await updateTranslationSettings({ language: "fr" })).toBe(true);
  expect(await loadTranslationSettings()).toEqual({ model: fixed, language: "fr", concurrency: 2 });
});

test("only local translation changes notify watchers, including corruption and removal", async () => {
  const changed = vi.fn();
  const stop = watchTranslationSettings(changed);
  try {
    await fakeBrowser.storage.sync.set({ [TRANSLATION_KEY]: defaults });
    await local.set({ preferences: {} });
    await local.set({ [TRANSLATION_KEY]: "broken" });
    // Chrome omits newValue on removal, unlike fake-browser's null.
    await fakeBrowser.storage.onChanged.trigger(
      { [TRANSLATION_KEY]: { oldValue: "broken" } },
      "local",
    );
  } finally {
    stop();
  }
  await local.set({ [TRANSLATION_KEY]: defaults });
  expect(changed.mock.calls).toEqual([[null], [defaults]]);
});
