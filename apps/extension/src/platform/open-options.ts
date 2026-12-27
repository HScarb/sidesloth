// The gear button and "Manage model services": an options tab already open is
// brought forward, otherwise one is opened. Both Chrome and Edge are covered by
// looking the tab up first instead of relying on openOptionsPage's behaviour.
import { browser } from "wxt/browser";
import { site, type TargetTab } from "./page-access";

function isOptions(url: string | undefined, page: string) {
  return url === page || url?.startsWith(`${page}#`);
}

// A hash-only navigation keeps the options page and any unsaved provider edits alive.
// Only the panel knows what the token refers to. It is consumed once, even on failure.
function waitForReturn(id: number, windowId: number, url: string, signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    const finish = (ok: boolean) => {
      browser.tabs.onUpdated.removeListener(updated);
      browser.tabs.onRemoved.removeListener(removed);
      signal.removeEventListener("abort", cancel);
      resolve(ok);
    };
    const cancel = () => finish(false);
    const removed = (tabId: number) => {
      if (tabId === id) cancel();
    };
    const updated = (tabId: number, change: { url?: string }, tab: { windowId: number }) => {
      if (id !== tabId || !change.url || change.url === url) return;
      finish(tab.windowId === windowId && change.url === url.replace("/connect/", "/return/"));
    };
    browser.tabs.onUpdated.addListener(updated);
    browser.tabs.onRemoved.addListener(removed);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

async function documentOf(tabId: number) {
  const [top] = await browser.scripting.executeScript({ target: { tabId }, func: () => true });
  return top?.frameId === 0 && top.result === true ? top.documentId : undefined;
}

export async function openSetup(
  target: TargetTab | null,
  signal: AbortSignal,
): Promise<"returned" | "changed"> {
  const page = browser.runtime.getURL("/options.html");
  const url = `${page}#/models/connect/${crypto.randomUUID()}`;
  try {
    const tabs = await browser.tabs.query({ currentWindow: true });
    const source = tabs.find((tab) => tab.active);
    if (!source) return "changed";
    const windowId = source.windowId;
    const original =
      target?.url && site(target.url) && source.id === target.tabId && source.url === target.url
        ? await documentOf(target.tabId).catch(() => undefined)
        : undefined;
    if (signal.aborted) return "changed";
    const existing = tabs.find((tab) => tab.windowId === windowId && isOptions(tab.url, page));
    const opened =
      existing?.id === undefined
        ? await browser.tabs.create({ windowId, url })
        : await browser.tabs.update(existing.id, { active: true, url });
    if (signal.aborted || opened?.id === undefined || opened.windowId !== windowId)
      return "changed";
    if (
      !(await waitForReturn(opened.id, windowId, url, signal)) ||
      !original ||
      !target ||
      signal.aborted
    )
      return "changed";
    const tab = await browser.tabs.get(target.tabId);
    if (
      tab.windowId !== windowId ||
      tab.url !== target.url ||
      tab.pendingUrl ||
      tab.discarded ||
      (await documentOf(target.tabId)) !== original ||
      signal.aborted
    )
      return "changed";
    const back = await browser.tabs.update(target.tabId, { active: true });
    if (
      back?.windowId === windowId &&
      back.url === target.url &&
      !back.pendingUrl &&
      back.active &&
      (await documentOf(target.tabId)) === original &&
      !signal.aborted
    )
      return "returned";
  } catch {
    // A closed tab, lost site grant or unreadable document must never bind the draft to another page.
  }
  return "changed";
}

export async function openOptions(hash = "#/models"): Promise<void> {
  const page = browser.runtime.getURL("/options.html");
  try {
    const open = (await browser.tabs.query({})).find((tab) => isOptions(tab.url, page));
    if (open?.id !== undefined) {
      await browser.tabs.update(open.id, { active: true });
      if (open.windowId !== undefined)
        await browser.windows.update(open.windowId, { focused: true });
      return;
    }
    await browser.tabs.create({ url: `${page}${hash}` });
  } catch {
    await browser.runtime.openOptionsPage().catch(() => undefined);
  }
}
