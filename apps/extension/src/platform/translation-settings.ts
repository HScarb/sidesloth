import type { ModelRef } from "@sidesloth/llm/settings";
import { browser } from "wxt/browser";
import * as z from "zod/mini";
import { ANSWER_LANGUAGES } from "./preferences";

export const TRANSLATION_KEY = "translation-settings";
export const MAX_CONCURRENCY = 32;
export type TranslationSettings = {
  model: "follow" | ModelRef;
  language: "answer" | keyof typeof ANSWER_LANGUAGES;
  concurrency: number;
};
export const TRANSLATION_LANGUAGES: TranslationSettings["language"][] = [
  "answer",
  ...(Object.keys(ANSWER_LANGUAGES) as (keyof typeof ANSWER_LANGUAGES)[]),
];
const id = z.string().check(z.regex(/\S/));
const schema: z.ZodMiniType<TranslationSettings> = z.object({
  model: z.union([z.literal("follow"), z.object({ provider: id, model: id })]),
  language: z.enum(TRANSLATION_LANGUAGES),
  concurrency: z.int().check(z.positive(), z.maximum(MAX_CONCURRENCY)),
});

// Only absence means follow. A damaged reference must never redirect page text.
function parse(value: unknown): TranslationSettings | null {
  if (value === undefined) return { model: "follow", language: "answer", concurrency: 2 };
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export async function loadTranslationSettings(): Promise<TranslationSettings | null> {
  try {
    return parse((await browser.storage.local.get(TRANSLATION_KEY))[TRANSLATION_KEY]);
  } catch {
    return null;
  }
}

let queue: Promise<unknown> = Promise.resolve();
export function updateTranslationSettings(change: Partial<TranslationSettings>): Promise<boolean> {
  const saved = queue
    .then(async () => {
      const current = await loadTranslationSettings();
      if (!current) return false;
      const next = parse({ ...current, ...change });
      if (!next) return false;
      await browser.storage.local.set({ [TRANSLATION_KEY]: next });
      return true;
    })
    .catch(() => false);
  queue = saved;
  return saved;
}

export function watchTranslationSettings(
  callback: (settings: TranslationSettings | null) => void,
): () => void {
  const changed = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    const change = area === "local" ? changes[TRANSLATION_KEY] : undefined;
    if (change) callback(parse(change.newValue));
  };
  browser.storage.onChanged.addListener(changed);
  return () => browser.storage.onChanged.removeListener(changed);
}
