import { browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { sendMessage } from "../src/platform/protocol";

export default defineBackground(() => {
  void browser.storage.local
    .setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })
    .catch(() => undefined);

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
