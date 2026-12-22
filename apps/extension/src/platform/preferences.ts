// The reader's preferences, all under one chrome.storage.local key.
import type { OutputLang } from "@sidesloth/core";
import { browser } from "wxt/browser";
import * as z from "zod/mini";

export const PREFERENCES_KEY = "preferences";
export const MAX_SYSTEM_PROMPT = 4000;
export const UI_LANGUAGES = ["browser", "zh-CN", "en"] as const;
export const THEMES = ["system", "light", "dark"] as const;
export const TEXT_SIZES = ["standard", "large", "larger"] as const;
/** Named in their own language, so everyone finds theirs whatever the interface is in. */
export const ANSWER_LANGUAGES = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  en: "English",
  ja: "日本語",
  ko: "한국어",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  pt: "Português",
  ru: "Русский",
} as const;
const answerLanguages = [
  "question",
  "interface",
  ...(Object.keys(ANSWER_LANGUAGES) as (keyof typeof ANSWER_LANGUAGES)[]),
] as const;

// One damaged field falls back by itself and leaves the others alone.
const schema = z.object({
  uiLanguage: z.catch(z.enum(UI_LANGUAGES), "browser"),
  theme: z.catch(z.enum(THEMES), "system"),
  textSize: z.catch(z.enum(TEXT_SIZES), "standard"),
  answerLanguage: z.catch(z.enum(answerLanguages), "question"),
  systemPrompt: z.catch(z.string().check(z.maxLength(MAX_SYSTEM_PROMPT)), ""),
});
export type Preferences = z.infer<typeof schema>;

export const parsePreferences = (value: unknown): Preferences =>
  schema.parse(value && typeof value === "object" ? value : {});

export const loadPreferences = async () =>
  parsePreferences((await browser.storage.local.get(PREFERENCES_KEY))[PREFERENCES_KEY]);

let queue: Promise<unknown> = Promise.resolve();
/** Writes one after another, each on top of the latest saved value. */
export function updatePreferences(change: Partial<Preferences>): Promise<void> {
  const saved = queue.then(async () => {
    const next = { ...(await loadPreferences()), ...change };
    await browser.storage.local.set({ [PREFERENCES_KEY]: next });
  });
  queue = saved.catch(() => undefined);
  return saved;
}

export function watchPreferences(callback: (preferences: Preferences) => void): () => void {
  const changed = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    const change = area === "local" ? changes[PREFERENCES_KEY] : undefined;
    if (change) callback(parsePreferences(change.newValue));
  };
  browser.storage.onChanged.addListener(changed);
  return () => browser.storage.onChanged.removeListener(changed);
}

export function outputLang({ uiLanguage, answerLanguage }: Preferences): OutputLang {
  const isFixed = answerLanguage !== "question" && answerLanguage !== "interface";
  const ui = uiLanguage === "browser" ? browser.i18n.getUILanguage() : uiLanguage;
  return {
    tag: isFixed ? answerLanguage : ui,
    followQuestion: answerLanguage === "question",
  };
}
