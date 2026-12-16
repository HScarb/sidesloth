import { browser } from "wxt/browser";
import type english from "../../public/_locales/en/messages.json";

export const msg = (key: keyof typeof english) => browser.i18n.getMessage(key);
export const language = () => browser.i18n.getUILanguage();
