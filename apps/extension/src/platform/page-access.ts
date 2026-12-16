import { browser } from "wxt/browser";
import * as schema from "zod/mini";
import { onMessage } from "./protocol";

export type TargetTab = { tabId: number; url: string | null; title: string | null };
export type Access = "granted" | "needs-grant" | "denied" | "unsupported";

export interface PageAccess {
  current(): TargetTab | null;
  onTargetChange(callback: (target: TargetTab | null) => void): () => void;
  access(tab: TargetTab): Promise<Access>;
  requestAccess(tab: TargetTab): Promise<Access>;
}

export function supportsSiteGrant() {
  return browser.runtime.getManifest().permissions?.includes("tabs") === true;
}

function site(url: string) {
  try {
    const { protocol, hostname, pathname, origin } = new URL(url);
    if (protocol !== "https:" && protocol !== "http:") return null;
    if (hostname === "chromewebstore.google.com") return null;
    if (hostname === "chrome.google.com" && pathname.startsWith("/webstore")) return null;
    if (hostname === "microsoftedge.microsoft.com" && pathname.startsWith("/addons")) return null;
    return origin;
  } catch {
    return null;
  }
}

async function access(tab: TargetTab): Promise<Access> {
  if (!tab.url) return "needs-grant";
  if (!site(tab.url)) return "unsupported";
  try {
    const [main] = await browser.scripting.executeScript({
      target: { tabId: tab.tabId },
      files: ["/reader.js"],
    });
    return main?.documentId && schema.string().safeParse(main.result).success
      ? "granted"
      : "denied";
  } catch {
    return "needs-grant";
  }
}

async function requestAccess(tab: TargetTab): Promise<Access> {
  if (!tab.url) return "needs-grant";
  const origin = site(tab.url);
  if (!origin) return "unsupported";
  if (!supportsSiteGrant()) return "needs-grant";
  try {
    const allowed = await browser.permissions.request({ origins: [`${origin}/*`] });
    return allowed ? access(tab) : "denied";
  } catch {
    return "denied";
  }
}

export function createChromePageAccess(): PageAccess {
  let target: TargetTab | null = null;

  function onTargetChange(callback: (target: TargetTab | null) => void) {
    let windowId: number | undefined;
    let generation = 0;

    const refresh = async () => {
      const query = ++generation;
      target = null;
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true }).catch(() => []);
      if (query !== generation) return;
      if (tab?.id === undefined) {
        callback(null);
        return;
      }
      windowId = tab.windowId;
      target = { tabId: tab.id, url: tab.url ?? null, title: tab.title ?? null };
      callback(target);
    };
    const activated = (info: { windowId: number }) => {
      if (windowId === undefined || info.windowId === windowId) void refresh();
    };
    const updated = (tabId: number, change: object) => {
      if (tabId !== target?.tabId) return;
      if ("url" in change || "status" in change || "title" in change) void refresh();
    };
    const unsubscribe = onMessage("targetChanged", ({ sender, data }) => {
      if (
        sender.id !== browser.runtime.id ||
        sender.url !== browser.runtime.getURL("/background.js")
      )
        return;
      if (schema.int().safeParse(data).success) activated({ windowId: data });
    });
    browser.tabs.onActivated.addListener(activated);
    browser.tabs.onUpdated.addListener(updated);
    browser.permissions.onAdded.addListener(refresh);
    browser.permissions.onRemoved.addListener(refresh);
    void refresh();

    return () => {
      generation++;
      target = null;
      unsubscribe();
      browser.tabs.onActivated.removeListener(activated);
      browser.tabs.onUpdated.removeListener(updated);
      browser.permissions.onAdded.removeListener(refresh);
      browser.permissions.onRemoved.removeListener(refresh);
    };
  }

  return {
    current: () => target,
    onTargetChange,
    access,
    requestAccess,
  };
}
