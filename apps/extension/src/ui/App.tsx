import { type Component, createSignal, Loading, lazy, onSettled, Show } from "solid-js";
import { createChat } from "../chat/chat";
import { createChatStore } from "../platform/chat-store";
import { createChromePageAccess } from "../platform/page-access";
import { loadSettings, type SettingsRead, watchSettings } from "../platform/settings";
import { ChatView } from "./ChatView";
import { Icon } from "./Icon";
import { msg } from "./i18n";

const SettingsView = lazy(() => import("./SettingsView"));

export const App: Component = () => {
  const [settings, setSettings] = createSignal<SettingsRead>({
    status: "ok",
    settings: { version: 1, provider: null },
  });
  const chat = createChat({ page: createChromePageAccess(), store: createChatStore(), settings });
  const [editing, setEditing] = createSignal(false);
  onSettled(() => {
    performance.mark("sidesloth:input-ready");
    let initial = true;
    void loadSettings().then((read) => {
      if (initial) setSettings(read);
    });
    const stop = watchSettings((read) => {
      initial = false;
      setSettings(read);
    });
    return () => {
      initial = false;
      stop();
    };
  });

  return (
    <>
      <div hidden={editing()}>
        <ChatView chat={chat} onSettings={() => setEditing(true)} />
      </div>
      <Show when={editing()}>
        <div class="grid gap-4 p-4 text-sm">
          <button
            type="button"
            data-toggle-settings
            class="flex items-center gap-1 justify-self-start rounded-lg p-1 text-link hover:bg-citation"
            onClick={() => setEditing(false)}
          >
            <Icon name="back" />
            {msg("settings_close")}
          </button>
          <Loading>
            <SettingsView onClearChats={chat.clearAll} />
          </Loading>
        </div>
      </Show>
    </>
  );
};
