import { createLlm } from "@sidesloth/llm";
import { type Component, createSignal, Loading, lazy, onSettled, Show } from "solid-js";
import { browser } from "wxt/browser";
import { createChat } from "../chat/chat";
import { createChatStore } from "../platform/chat-store";
import { createGuardedFetch } from "../platform/guarded-fetch";
import { createChromePageAccess } from "../platform/page-access";
import { loadSettings, type SettingsRead, watchSettings } from "../platform/settings";
import { Composer, type Fallback, FallbackNote, MessageList, PageStatus } from "./ChatView";
import { msg } from "./i18n";

const SettingsView = lazy(() => import("./SettingsView"));

export const App: Component = () => {
  const [settings, setSettings] = createSignal<SettingsRead>({
    status: "ok",
    settings: { version: 1, provider: null },
  });
  const guarded = createGuardedFetch(settings);
  const chat = createChat({
    page: createChromePageAccess(),
    store: createChatStore(),
    settings,
    llmFor: (provider) => createLlm(provider, { fetch: guarded }),
    language: () => browser.i18n.getUILanguage(),
    flows: () => import("@sidesloth/core"),
  });
  const [view, setView] = createSignal<"page" | "settings">("page");
  const [fallback, setFallback] = createSignal<Fallback>(null);

  onSettled(() => {
    performance.mark("sidesloth:input-ready");
    void loadSettings().then(setSettings);
    return watchSettings(setSettings);
  });

  return (
    <div class="flex min-h-dvh flex-col gap-5 p-4">
      <header class="flex items-center justify-between border-b border-divider pb-3">
        <h1>
          <picture>
            <source media="(prefers-color-scheme: dark)" srcset="/brand/logo-dark.svg" />
            <img src="/brand/logo.svg" width="140" height="32" alt={msg("app_name")} />
          </picture>
        </h1>
        <button
          type="button"
          data-toggle-settings
          class="rounded-lg px-2 py-1 text-sm text-link hover:bg-citation"
          onClick={() => setView(view() === "page" ? "settings" : "page")}
        >
          {view() === "page" ? msg("settings_open") : msg("settings_close")}
        </button>
      </header>
      <Show when={view() === "settings"}>
        <Loading>
          <SettingsView onClearChats={chat.clearAll} />
        </Loading>
      </Show>
      <div class="flex flex-1 flex-col gap-5" hidden={view() !== "page"}>
        <PageStatus chat={chat} onFallback={setFallback} />
        <MessageList chat={chat} onFallback={setFallback} />
        <FallbackNote fallback={fallback()} />
        <div class="mt-auto">
          <Composer chat={chat} />
        </div>
      </div>
    </div>
  );
};
