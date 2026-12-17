import type { PageDoc, TextAnchor } from "@sidesloth/perception";
import { readResultSchema } from "@sidesloth/perception/schema";
import { browser } from "wxt/browser";
import * as schema from "zod/mini";
import { HANDLER_KEY, type HighlightHandler, type ShowResult } from "./highlight-handler";
import { onMessage } from "./protocol";

export type TargetTab = { tabId: number; url: string | null; title: string | null };
export type Access = "granted" | "needs-grant" | "denied" | "unsupported";
/** documentId stays in memory only; it names the exact document the snapshot came from. */
export type Snapshot = { doc: PageDoc; documentId: string };
export type ReadFailure = "empty" | "navigated" | "no-access" | "injection-failed" | "cancelled";
export type ReadOutcome = { ok: true; snapshot: Snapshot } | { ok: false; reason: ReadFailure };
export type HighlightOutcome = "shown" | "not-found" | "ambiguous" | "gone";

export interface PageAccess {
  current(): TargetTab | null;
  onTargetChange(callback: (target: TargetTab | null) => void): () => void;
  /** Queries only: injects a one-line probe, never the reader, and never prompts. */
  access(tab: TargetTab): Promise<Access>;
  requestAccess(tab: TargetTab): Promise<Access>;
  /** Injects reader.js; a navigation while it runs voids the result. */
  read(tab: TargetTab, signal: AbortSignal): Promise<ReadOutcome>;
  /**
   * Injects highlight.js into the document the snapshot came from (once per
   * document), then highlights the anchor there. "gone" when that document no
   * longer exists. Without a documentId it targets the tab's current page.
   */
  highlight(
    tab: TargetTab,
    documentId: string | null,
    anchor: TextAnchor,
  ): Promise<HighlightOutcome>;
  /** A site grant was revoked (permissions.onRemoved); the callback gets each removed origin. */
  onAccessRevoked(callback: (origin: string) => void): () => void;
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

/** The light check: can a script run in the tab's top document right now? */
async function access(tab: TargetTab): Promise<Access> {
  if (!tab.url) return "needs-grant";
  if (!site(tab.url)) return "unsupported";
  try {
    const [main] = await browser.scripting.executeScript({
      target: { tabId: tab.tabId },
      func: () => true,
    });
    return main?.documentId && main.result === true ? "granted" : "denied";
  } catch {
    return "needs-grant";
  }
}

async function requestAccess(tab: TargetTab): Promise<Access> {
  if (!tab.url) return "needs-grant";
  const origin = site(tab.url);
  if (!origin) return "unsupported";
  try {
    const allowed = await browser.permissions.request({ origins: [`${origin}/*`] });
    return allowed ? access(tab) : "denied";
  } catch {
    return "denied";
  }
}

const withoutHash = (url: string) => url.split("#", 1)[0];

async function read(tab: TargetTab, signal: AbortSignal): Promise<ReadOutcome> {
  if (!tab.url || !site(tab.url)) return { ok: false, reason: "no-access" };
  let navigated = false;
  const updated = (tabId: number, change: { url?: string; status?: string }) => {
    if (tabId === tab.tabId && (change.url !== undefined || change.status === "loading")) {
      navigated = true;
    }
  };
  browser.tabs.onUpdated.addListener(updated);
  try {
    const [main] = await browser.scripting.executeScript({
      target: { tabId: tab.tabId },
      files: ["/reader.js"],
    });
    if (signal.aborted) return { ok: false, reason: "cancelled" };
    if (navigated) return { ok: false, reason: "navigated" };
    const parsed = readResultSchema.safeParse(main?.result);
    if (!main?.documentId || !parsed.success) return { ok: false, reason: "injection-failed" };
    if (!parsed.data.ok) return { ok: false, reason: "empty" };
    if (withoutHash(parsed.data.doc.url) !== withoutHash(tab.url)) {
      return { ok: false, reason: "navigated" };
    }
    return { ok: true, snapshot: { doc: parsed.data.doc, documentId: main.documentId } };
  } catch {
    if (signal.aborted) return { ok: false, reason: "cancelled" };
    if (navigated) return { ok: false, reason: "navigated" };
    return {
      ok: false,
      reason: (await access(tab)) === "granted" ? "injection-failed" : "no-access",
    };
  } finally {
    browser.tabs.onUpdated.removeListener(updated);
  }
}

async function highlight(
  tab: TargetTab,
  documentId: string | null,
  anchor: TextAnchor,
): Promise<HighlightOutcome> {
  const target = documentId
    ? { tabId: tab.tabId, documentIds: [documentId] }
    : { tabId: tab.tabId };
  try {
    await browser.scripting.executeScript({ target, files: ["/highlight.js"] });
    const [main] = await browser.scripting.executeScript({
      target,
      func: (key: string, value: TextAnchor): ShowResult | "missing" => {
        const handler = Reflect.get(globalThis, Symbol.for(key)) as HighlightHandler | undefined;
        return handler ? handler.show(value) : "missing";
      },
      args: [HANDLER_KEY, anchor],
    });
    const result = main?.result;
    if (result === "shown" || result === "not-found" || result === "ambiguous") return result;
    return "gone";
  } catch {
    return documentId ? "gone" : "not-found";
  }
}

function onAccessRevoked(callback: (origin: string) => void) {
  const removed = (permissions: { origins?: string[] }) => {
    for (const pattern of permissions.origins ?? []) {
      const origin = /^(https?:\/\/[^/]+)\/\*$/.exec(pattern)?.[1];
      if (origin) callback(origin);
    }
  };
  browser.permissions.onRemoved.addListener(removed);
  return () => browser.permissions.onRemoved.removeListener(removed);
}

export const originOf = (url: string | null) => {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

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
    // highlight.js keeps a port open while a highlight is shown; accepting it
    // here ties the highlight to this panel, so closing the panel clears it.
    const ports = new Set<ReturnType<typeof browser.runtime.connect>>();
    const connected = (port: ReturnType<typeof browser.runtime.connect>) => {
      if (port.name !== "sidesloth-highlight" || port.sender?.id !== browser.runtime.id) return;
      ports.add(port);
      port.onDisconnect.addListener(() => ports.delete(port));
    };
    browser.runtime.onConnect.addListener(connected);
    browser.tabs.onActivated.addListener(activated);
    browser.tabs.onUpdated.addListener(updated);
    browser.permissions.onAdded.addListener(refresh);
    browser.permissions.onRemoved.addListener(refresh);
    void refresh();

    return () => {
      generation++;
      target = null;
      unsubscribe();
      browser.runtime.onConnect.removeListener(connected);
      for (const port of ports) port.disconnect();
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
    read,
    highlight,
    onAccessRevoked,
  };
}
