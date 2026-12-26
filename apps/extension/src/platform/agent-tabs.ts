import type { AgentTab, AgentTabs } from "@sidesloth/core";
import { type Browser, browser } from "wxt/browser";
import {
  access,
  matchesPage,
  type ReadFailure,
  read,
  site,
  timedOut,
  withDeadline,
} from "./page-access";
import { claim, createAgentPage, sleep, waitLoaded } from "./page-actor";

const BUSY = "Another answer is using this tab. Try again when it has finished.";
/** A tab says it is still showing the old page for a moment after it was told to go on. */
const START_MS = 150;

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
  beforeAction?: (tabId?: number) => Promise<void>,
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

  /** Puts actor.js into the document; undefined when it is another one by now or out of reach. */
  async function inject(tabId: number, documentId?: string) {
    const target = documentId ? { tabId, documentIds: [documentId] } : { tabId };
    const [main] = await withDeadline(
      () => browser.scripting.executeScript({ target, files: ["/actor.js"] }),
      signal,
    );
    return main?.documentId;
  }

  async function opened(tabId: number) {
    await sleep(START_MS);
    await waitLoaded(tabId, signal);
    const tab = await get(tabId);
    return (tab && (await describe(tab))) ?? "The tab was closed.";
  }

  return {
    async attach({ tabId }, documentId) {
      const tab = await get(tabId);
      const url = tab?.url ?? "";
      const origin = site(url);
      if (!tab || !origin) return failure["no-access"];
      if (tab.discarded || tab.status === "unloaded") return "This tab is not loaded.";
      if (!claim(tabId, signal)) return BUSY;
      onRead(origin);
      try {
        const id = await inject(tabId, documentId);
        if (!id) return failure["injection-failed"];
        return createAgentPage(
          { tabId, documentId: id, url, title: tab.title ?? "" },
          signal,
          beforeAction,
        );
      } catch (error) {
        signal.throwIfAborted();
        if (error === timedOut) return failure.timeout;
        const allowed = await access({ tabId, url, title: null }, signal);
        return failure[allowed === "granted" ? "navigated" : "no-access"];
      }
    },
    async open(target) {
      signal.throwIfAborted();
      if ("back" in target) {
        const tab = await get(target.back);
        if (!tab || !claim(target.back, signal)) return tab ? BUSY : "The tab was closed.";
        if (beforeAction) await beforeAction(target.back);
        await browser.tabs.goBack(target.back);
        return opened(target.back);
      }
      const { url, tabId } = target;
      if (!site(url)) return "This address cannot be opened.";
      if (tabId === undefined) {
        // In the reader's window, but never in front of what they are looking at.
        if (beforeAction) await beforeAction();
        const tab = await browser.tabs.create({ windowId, url, active: false });
        return tab.id === undefined ? "The tab was closed." : opened(tab.id);
      }
      if (!(await get(tabId))) return "The tab was closed.";
      if (!claim(tabId, signal)) return BUSY;
      if (beforeAction) await beforeAction(tabId);
      await browser.tabs.update(tabId, { url });
      return opened(tabId);
    },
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
