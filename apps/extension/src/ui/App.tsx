import { type Component, createSignal, onSettled } from "solid-js";
import { createChat } from "../chat/chat";
import { createChatStore } from "../platform/chat-store";
import { openOptions } from "../platform/open-options";
import { createChromePageAccess } from "../platform/page-access";
import { loadModels, type ModelsRead, watchModels } from "../platform/settings";
import { ChatView } from "./ChatView";

const NONE: ModelsRead = {
  status: "ok",
  settings: { version: 2, providers: [] },
  choice: { selected: null, effort: {} },
  results: {},
};

export const App: Component = () => {
  const [models, setModels] = createSignal<ModelsRead>(NONE);
  const chat = createChat({ page: createChromePageAccess(), store: createChatStore(), models });
  onSettled(() => {
    performance.mark("sidesloth:input-ready");
    let read = 0;
    let closed = false;
    // Every change rereads all three keys, so a late read never overwrites a newer one.
    const refresh = () => {
      const mine = ++read;
      void loadModels().then((next) => {
        if (!closed && mine === read) setModels(next);
      });
    };
    refresh();
    const stop = watchModels(refresh);
    return () => {
      closed = true;
      stop();
    };
  });

  return <ChatView chat={chat} onSettings={() => void openOptions()} />;
};
