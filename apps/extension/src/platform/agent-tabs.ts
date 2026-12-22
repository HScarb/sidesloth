import type { AgentTab, AgentTabs } from "@sidesloth/core";
import { type Browser, browser } from "wxt/browser";
import { access, matchesPage, type ReadFailure, read, site } from "./page-access";

const failure: Record<ReadFailure, string> = {
  navigated: "This tab has changed.",
  ad: "The video is playing an ad. Its captions can be read when the ad ends.",
  timeout: "This tab did not respond.",
  empty: "This page has no readable content.",
  "no-access": "Access to this page was denied.",
  "injection-failed": "Cannot read this page.",
  cancelled: "Reading was cancelled.",
};

/** One run in the sending window. The core re-inspects before reusing any cached snapshot. */
export function createAgentTabs(
  windowId: number,
  signal: AbortSignal,
  onRead: (origin: string) => void,
): AgentTabs {
  async function get(tabId: number) {
    signal.throwIfAborted();
    const tab = await browser.tabs.get(tabId).catch(() => undefined);
    signal.throwIfAborted();
    return tab?.windowId === windowId ? tab : undefined;
  }

  async function describe(tab: Browser.tabs.Tab): Promise<AgentTab | undefined> {
    if (tab.windowId !== windowId || tab.id === undefined) return;
    const url = tab.url ?? "";
    const loaded = !tab.discarded && tab.status !== "unloaded";
    const page = { tabId: tab.id, url, title: tab.title ?? "", loaded };
    const origin = site(url);
    if (!origin) return { ...page, access: "unsupported" };
    const granted = await browser.permissions
      .contains({ origins: [`${origin}/*`] })
      .catch(() => false);
    signal.throwIfAborted();
    if (granted) return { ...page, access: "granted" };
    // activeTab does not appear in permissions.contains. A probe that ran
    // after navigation must not reveal the previous URL's query or hash.
    if (loaded && (await access(page, signal)) === "granted") {
      if (!matchesPage(await get(tab.id), windowId, page)) return;
      return { ...page, access: "granted" };
    }
    signal.throwIfAborted();
    return { ...page, access: "needs-grant" };
  }

  return {
    async list() {
      signal.throwIfAborted();
      const tabs = await browser.tabs.query({ windowId });
      signal.throwIfAborted();
      const pages = await Promise.all(tabs.map(describe));
      return pages.filter((page) => page !== undefined);
    },
    async inspect(tabId) {
      const tab = await get(tabId);
      return tab && describe(tab);
    },
    async read(tab) {
      const origin = site(tab.url);
      if (!origin || !tab.loaded || tab.access !== "granted") return failure["no-access"];
      if (!matchesPage(await get(tab.tabId), windowId, tab)) return failure.navigated;
      onRead(origin);
      const result = await read(tab, signal);
      signal.throwIfAborted();
      if (!result.ok) return failure[result.reason];
      if (!matchesPage(await get(tab.tabId), windowId, tab)) return failure.navigated;
      return result.snapshot;
    },
  };
}
