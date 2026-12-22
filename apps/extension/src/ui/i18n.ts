import { browser } from "wxt/browser";
import type english from "../../public/_locales/en/messages.json";

export type MessageKey = keyof typeof english;
type Entry = { message: string; placeholders?: Record<string, { content: string }> };
export type Messages = { language: string; entries: Record<string, Entry> };

/** Chrome cannot switch its own messages at run time, so a chosen language is read from the package. */
export async function loadMessages(uiLanguage: string): Promise<Messages | null> {
  if (uiLanguage === "browser") return null;
  const path = `/_locales/${uiLanguage.replace("-", "_")}/messages.json`;
  const response = await fetch(browser.runtime.getURL(path as "/"));
  return { language: uiLanguage, entries: await response.json() };
}

/** Fills in placeholders the way chrome.i18n does: $NAME$ stands for "$1", "$2" and so on. */
export function format(messages: Messages, key: MessageKey, substitutions: string[] = []): string {
  const entry = messages.entries[key];
  if (!entry) return "";
  return entry.message.replace(/\$(\w+)\$/g, (_, name: string) => {
    const content = entry.placeholders?.[name.toLowerCase()]?.content ?? "";
    return content.replace(/\$(\d)/g, (_, n: string) => substitutions[Number(n) - 1] ?? "");
  });
}

let chosen: Messages | null = null;
/** null: the browser's language. Text already on screen does not change. */
export const setMessages = (messages: Messages | null) => {
  chosen = messages;
};

export const msg = (key: MessageKey, ...substitutions: string[]) =>
  chosen ? format(chosen, key, substitutions) : browser.i18n.getMessage(key, substitutions);
export const language = () => chosen?.language ?? browser.i18n.getUILanguage();
