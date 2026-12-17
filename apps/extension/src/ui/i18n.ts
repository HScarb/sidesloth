import { browser } from "wxt/browser";
import type english from "../../public/_locales/en/messages.json";

export type MessageKey = keyof typeof english;
export const msg = (key: MessageKey, ...substitutions: string[]) =>
  browser.i18n.getMessage(key, substitutions);
export const language = () => browser.i18n.getUILanguage();
