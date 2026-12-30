import "../src/platform/zod-jitless";
import { type Browser, browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { issuePanelProof, panelIdentity } from "../src/network/panel-proof";
import { consumeNetwork, serveNetwork } from "../src/network/serve";
import { readCaptions } from "../src/platform/captions";
import { createChatStore } from "../src/platform/chat-store";
import { EXCERPT_CHARS } from "../src/platform/excerpt-limits";
import { openOptions } from "../src/platform/open-options";
import { onAccessRevoked } from "../src/platform/page-access";
import { loadPreferences, watchPreferences } from "../src/platform/preferences";
import {
  attachSchema,
  type Command,
  commandSchema,
  type InboxExcerpt,
  inboxKey,
  onMessage,
  sendMessage,
} from "../src/platform/protocol";
import { loadTarget, removeLegacySettings } from "../src/platform/settings";
import { RECORDING_PORT } from "../src/recording/protocol";
import { serveRecording } from "../src/recording/serve";
import { execute, guardedLlm } from "../src/runtime/execute";
import { executeMarkdown } from "../src/runtime/markdown";
import { createRuntime } from "../src/runtime/runtime";
import { TRANSLATION_PORT } from "../src/translation/protocol";
import { registerTranslation, serveTranslation, toggleTranslation } from "../src/translation/serve";
import { format, loadMessages } from "../src/ui/i18n";
import { VIDEO_PORT } from "../src/video/protocol";
import { syncVideoScripts } from "../src/video/register";
import { abortXVideos, serveVideo } from "../src/video/serve";
import { clearSummaries, watchVideoSettings } from "../src/video/storage";

/** The sender's page in this extension, compared by origin and path: the options page has a hash. */
function fromPage(
  sender: { id?: string; url?: string } | undefined,
  path: "/sidepanel.html" | "/options.html",
) {
  if (sender?.id !== browser.runtime.id || !sender.url) return false;
  try {
    const url = new URL(sender.url);
    const expected = new URL(browser.runtime.getURL(path));
    return url.origin === expected.origin && url.pathname === expected.pathname;
  } catch {
    return false;
  }
}

export const fromPanel = (sender?: { id?: string; url?: string }) =>
  fromPage(sender, "/sidepanel.html");
export const fromOptions = (sender?: { id?: string; url?: string }) =>
  fromPage(sender, "/options.html");

/** The side panel may send any command; the options page may only clear conversations or recordings. */
export function accepts(sender: { id?: string; url?: string } | undefined, command: Command) {
  return (
    fromPanel(sender) ||
    (fromOptions(sender) && (command.type === "clear" || command.type === "clear-recordings"))
  );
}

/** The worker never keeps a chosen language: it is read each time a title is needed. */
async function summaryTitle(title: string) {
  const messages = await loadPreferences()
    .then(({ uiLanguage }) => loadMessages(uiLanguage))
    .catch(() => null);
  return messages
    ? format(messages, "chat_summary_title", [title])
    : browser.i18n.getMessage("chat_summary_title", [title]);
}

/** Must run inside the user's click, before any await. */
async function openPanel(tab: Browser.tabs.Tab) {
  if (tab.id === undefined) return;
  await browser.sidePanel.open({ tabId: tab.id });
  void sendMessage("targetChanged", tab.windowId).catch(() => undefined);
}

const MENU = "add-excerpt";
const TRANSLATE = "translate-page";

export function registerMenus() {
  // Serialize creation and language changes: an older locale file can finish loading last.
  let pending = Promise.resolve();
  let lastLanguage: string | undefined;
  const sync = (install: boolean, preference?: string) => {
    const apply = async () => {
      if (install) await new Promise<void>((resolve) => browser.contextMenus.removeAll(resolve));
      const language =
        preference ?? (await loadPreferences().catch(() => null))?.uiLanguage ?? "browser";
      if (!install && language === lastLanguage) return;
      const messages = await loadMessages(language).catch(() => null);
      const title =
        (messages && format(messages, "translate_menu")) ||
        browser.i18n.getMessage("translate_menu");
      if (install) {
        browser.contextMenus.create({
          id: TRANSLATE,
          contexts: ["page"],
          documentUrlPatterns: ["https://*/*", "http://*/*"],
          title,
        });
        browser.contextMenus.create({
          id: MENU,
          contexts: ["selection"],
          title: browser.i18n.getMessage("excerpt_menu"),
        });
      } else {
        await browser.contextMenus.update(TRANSLATE, { title });
      }
      lastLanguage = messages?.language ?? "browser";
    };
    pending = pending.then(apply).catch(() => {
      lastLanguage = undefined;
    });
  };
  browser.runtime.onInstalled.addListener(() => sync(true));
  browser.runtime.onStartup.addListener(() => sync(false));
  watchPreferences(({ uiLanguage }) => sync(false, uiLanguage));
}

/** Leaves the text for the window's panel; the browser has already joined its lines. */
async function addExcerpt(info: Browser.contextMenus.OnClickData, tab: Browser.tabs.Tab) {
  if (tab.id === undefined || !tab.url) return;
  const excerpt: InboxExcerpt = {
    at: Date.now(),
    tabId: tab.id,
    url: tab.url,
    title: tab.title ?? "",
    text: info.editable ? "" : (info.selectionText ?? "").trim().slice(0, EXCERPT_CHARS + 1),
  };
  await browser.storage.session.set({ [inboxKey(tab.windowId)]: excerpt });
}

export default defineBackground(() => {
  void browser.storage.local
    .setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })
    .catch(() => undefined);

  const channel = new BroadcastChannel("sidesloth-chats");
  const store = createChatStore();
  // Never leave a badge from a previous worker on an interrupted run.
  const badge = (text: string) => void browser.action.setBadgeText({ text }).catch(() => undefined);
  badge("");
  const runtime = createRuntime({
    badge,
    store,
    target: loadTarget,
    consumeNetwork,
    execute,
    executeMarkdown,
    ping: () => void browser.runtime.getPlatformInfo(),
    summaryTitle,
    notify: (change) => channel.postMessage(change),
    async clearSelections() {
      abortXVideos();
      await clearSummaries();
      const keys = Object.keys(await browser.storage.session.get(null));
      await browser.storage.session.remove(
        keys.filter((key) => /^panel:(conversation|excerpt):/.test(key)),
      );
    },
  });
  onAccessRevoked(runtime.revoke);
  self.addEventListener("message", issuePanelProof);
  onMessage("chat", ({ sender, data }) => {
    const request = commandSchema.safeParse(data);
    if (!request.success || !accepts(sender, request.data))
      return { ok: false, reason: "failed" } as const;
    const cmd = request.data;
    if (cmd.type === "send" && cmd.network) {
      if (sender.url !== browser.runtime.getURL("/sidepanel.html"))
        return { ok: false, reason: "failed" } as const;
      return runtime.command(cmd, panelIdentity(sender.documentId, cmd.networkProof));
    }
    return runtime.command(cmd);
  });
  registerTranslation();
  browser.runtime.onConnect.addListener((port) => {
    if (serveNetwork(port)) return;
    if (port.name === TRANSLATION_PORT) return serveTranslation(port);
    if (port.name === VIDEO_PORT)
      return serveVideo(port, {
        captions: readCaptions,
        target: loadTarget,
        llm: guardedLlm,
        openOptions,
        openPanel,
      });
    if (port.name === RECORDING_PORT && fromPanel(port.sender))
      return serveRecording(port, async (record) => {
        await store.saveRecording(record);
        channel.postMessage({ recordings: true });
      });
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

  registerMenus();
  browser.runtime.onInstalled.addListener(() => {
    void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
    void removeLegacySettings();
    void syncVideoScripts();
  });
  browser.runtime.onStartup.addListener(() => void syncVideoScripts());
  // Unregistering a script does not tear it down in already open documents.
  const stopX = () => {
    abortXVideos();
    void browser.tabs.query({}).then((tabs) => {
      for (const { id, url } of tabs) {
        if (id !== undefined && (!url || url.startsWith("https://x.com/")))
          void browser.tabs.sendMessage(id, "stop-x-video", { frameId: 0 }).catch(() => undefined);
      }
    });
  };
  watchVideoSettings((settings) => {
    if (!settings.x) stopX();
    void syncVideoScripts();
  });
  browser.permissions.onRemoved.addListener(({ origins }) => {
    if (
      origins?.some(
        (origin) =>
          origin === "<all_urls>" || ["*", "*.x.com", "x.com"].includes(origin.split("/")[2] ?? ""),
      )
    )
      stopX();
  });

  browser.action.onClicked.addListener((tab) => void openPanel(tab));
  browser.contextMenus.onClicked.addListener((info, tab) => {
    // No tab: the text is in the side panel itself.
    if (!tab) return;
    if (info.menuItemId === TRANSLATE) return toggleTranslation(info, tab);
    if (info.menuItemId !== MENU) return;
    void openPanel(tab);
    void addExcerpt(info, tab);
  });
});
