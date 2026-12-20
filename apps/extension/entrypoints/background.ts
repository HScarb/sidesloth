import "../src/platform/zod-jitless";
import { browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { createChatStore } from "../src/platform/chat-store";
import { createChromePageAccess } from "../src/platform/page-access";
import { attachSchema, commandSchema, onMessage, sendMessage } from "../src/platform/protocol";
import { loadSettings } from "../src/platform/settings";
import { execute } from "../src/runtime/execute";
import { createRuntime } from "../src/runtime/runtime";

export function fromPanel(sender?: { id?: string; url?: string }) {
  return (
    sender?.id === browser.runtime.id && sender?.url === browser.runtime.getURL("/sidepanel.html")
  );
}

export default defineBackground(() => {
  void browser.storage.local
    .setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })
    .catch(() => undefined);

  const channel = new BroadcastChannel("sidesloth-chats");
  const runtime = createRuntime({
    store: createChatStore(),
    provider: loadSettings,
    execute,
    ping: () => void browser.runtime.getPlatformInfo(),
    summaryTitle: (title) => browser.i18n.getMessage("chat_summary_title", [title]),
    notify: (change) => channel.postMessage(change),
    async clearSelections() {
      const keys = Object.keys(await browser.storage.session.get(null));
      await browser.storage.session.remove(
        keys.filter((key) => key.startsWith("panel:conversation:")),
      );
    },
  });
  createChromePageAccess().onAccessRevoked(runtime.revoke);
  onMessage("chat", ({ sender, data }) => {
    const request = commandSchema.safeParse(data);
    if (!fromPanel(sender) || !request.success) return { ok: false, reason: "failed" } as const;
    return runtime.command(request.data);
  });
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== "chat" || !fromPanel(port.sender)) {
      port.disconnect();
      return;
    }
    let closed = false;
    let detach: (() => void) | undefined;
    port.onDisconnect.addListener(() => {
      closed = true;
      detach?.();
    });
    const attach = (data: unknown) => {
      port.onMessage.removeListener(attach);
      const request = attachSchema.safeParse(data);
      if (!request.success) return port.disconnect();
      void runtime
        .attach(request.data.id, (event) => {
          if (!closed) {
            try {
              port.postMessage(event);
            } catch {
              closed = true;
              detach?.();
            }
          }
        })
        .then((unsubscribe) => {
          if (closed) unsubscribe();
          else detach = unsubscribe;
        })
        .catch(() => port.disconnect());
    };
    port.onMessage.addListener(attach);
  });

  browser.runtime.onInstalled.addListener(() => {
    void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
  });

  browser.action.onClicked.addListener((tab) => {
    if (tab.id === undefined) return;
    void browser.sidePanel.open({ tabId: tab.id }).then(() => {
      void sendMessage("targetChanged", tab.windowId).catch(() => undefined);
    });
  });
});
