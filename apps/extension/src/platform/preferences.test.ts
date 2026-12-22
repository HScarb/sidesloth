import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import {
  loadPreferences,
  outputLang,
  PREFERENCES_KEY,
  parsePreferences,
  updatePreferences,
} from "./preferences";

const defaults = {
  uiLanguage: "browser",
  theme: "system",
  textSize: "standard",
  answerLanguage: "question",
  systemPrompt: "",
};

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

test("nothing saved gives the defaults, and a damaged field leaves the others alone", async () => {
  expect(await loadPreferences()).toEqual(defaults);
  expect(parsePreferences("broken")).toEqual(defaults);
  expect(parsePreferences({ theme: "pink", textSize: "large", systemPrompt: 5 })).toEqual({
    ...defaults,
    textSize: "large",
  });
});

test("changes made at the same time are all kept", async () => {
  await Promise.all([
    updatePreferences({ theme: "dark" }),
    updatePreferences({ systemPrompt: "Be brief." }),
  ]);
  expect((await fakeBrowser.storage.local.get(PREFERENCES_KEY))[PREFERENCES_KEY]).toEqual({
    ...defaults,
    theme: "dark",
    systemPrompt: "Be brief.",
  });
});

test("the answer language follows the question, the interface or a fixed choice", () => {
  vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("fr-CA");
  const lang = (change: object) => outputLang(parsePreferences(change));
  expect(lang({})).toEqual({ tag: "fr-CA", followQuestion: true });
  expect(lang({ uiLanguage: "zh-CN" })).toEqual({ tag: "zh-CN", followQuestion: true });
  expect(lang({ answerLanguage: "interface", uiLanguage: "en" })).toEqual({
    tag: "en",
    followQuestion: false,
  });
  expect(lang({ answerLanguage: "ja", uiLanguage: "en" })).toEqual({
    tag: "ja",
    followQuestion: false,
  });
});
