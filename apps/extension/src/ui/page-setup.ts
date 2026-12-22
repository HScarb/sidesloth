// What the side panel and the options page do before they render: language,
// theme and text size, and following later changes to them.
import { loadPreferences, type Preferences, watchPreferences } from "../platform/preferences";
import { language, loadMessages, msg, setMessages } from "./i18n";

/** public/appearance.js applies this copy, now and before the next first paint. */
function copyAppearance({ theme, textSize }: Preferences) {
  const next = JSON.stringify({ theme, textSize });
  if (localStorage.getItem("appearance") === next) return;
  localStorage.setItem("appearance", next);
  // The browser tells the other pages, but not the one that wrote it.
  dispatchEvent(new Event("storage"));
}

/** A new language needs a reload; canReload says whether that would lose the reader's work. */
export async function setUpPage(canReload: () => boolean = () => true) {
  // An unreadable setting must not keep the page from opening.
  const read = await loadPreferences().catch(() => null);
  if (read) copyAppearance(read);
  const uiLanguage = read?.uiLanguage ?? "browser";
  setMessages(await loadMessages(uiLanguage).catch(() => null));
  document.documentElement.lang = language();
  document.title = msg("app_name");
  watchPreferences((next) => {
    copyAppearance(next);
    if (next.uiLanguage !== uiLanguage && canReload()) location.reload();
  });
}
