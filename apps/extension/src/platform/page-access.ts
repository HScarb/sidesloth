import { matchVideo, PLAYING_VIDEO, toVideoDoc, videoKey } from "@sidesloth/adapters";
import type { PageDoc, TextAnchor } from "@sidesloth/perception";
import { readResultSchema } from "@sidesloth/perception/schema";
import { type Browser, browser } from "wxt/browser";
import * as schema from "zod/mini";
import { readCaptions } from "./captions";
import { EXCERPT_CHARS } from "./excerpt-limits";
import { HIGHLIGHT_PORT } from "./highlight-handler";
import { PAGE_TIMEOUT_MS, type Port } from "./port-listener";
import { onMessage } from "./protocol";
import { SELECTION_PORT } from "./selection-handler";

export type TargetTab = { tabId: number; url: string | null; title: string | null };
export type Access = "granted" | "needs-grant" | "denied" | "unsupported";
/** The documentId pins a citation to the exact document the snapshot came from. */
export type Snapshot = { doc: PageDoc; documentId: string };
export type ReadFailure =
  "ad" | "empty" | "navigated" | "no-access" | "injection-failed" | "cancelled" | "timeout";
export type ReadOutcome = { ok: true; snapshot: Snapshot } | { ok: false; reason: ReadFailure };
/** Text selected in the exact document; empty when nothing usable is selected. */
export type PageSelection = { text: string; documentId: string };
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
   * Activates the source tab in this window and highlights the exact document.
   * A missing or changed source returns "gone". Without a documentId the
   * current document in that tab is used.
   */
  highlight(
    tab: TargetTab,
    documentId: string | null,
    anchor: TextAnchor,
  ): Promise<HighlightOutcome>;
  /** Activates the tab if it still plays the citation's video and moves playback there. */
  seek(tab: TargetTab, videoUrl: string, seconds: number): Promise<"shown" | "gone">;
  /**
   * Injects selection.js and reports the selected text whenever it changes. null means the
   * document is gone or could not be reached, and nothing more will follow. Returns stop.
   */
  watchSelection(tab: TargetTab, callback: (selection: PageSelection | null) => void): () => void;
  /** A site grant was revoked (permissions.onRemoved); the callback gets each removed origin. */
  onAccessRevoked(callback: (origin: string) => void): () => void;
}

export const timedOut = Symbol("page timeout");

// Chrome can't cancel executeScript. Stop waiting, and guard any subsequent
// injection or connection with the same deadline as the first call.
export async function withDeadline<T>(
  task: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
) {
  parent?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(() => controller.abort(timedOut), PAGE_TIMEOUT_MS);
  parent?.addEventListener("abort", abort);
  try {
    const stopped = new Promise<never>((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason));
    });
    return await Promise.race([stopped, task(controller.signal)]);
  } finally {
    clearTimeout(timeout);
    parent?.removeEventListener("abort", abort);
  }
}

export function site(url: string) {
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
async function probe(tabId: number): Promise<Access> {
  try {
    const [main] = await browser.scripting.executeScript({ target: { tabId }, func: () => true });
    return main?.documentId && main.result === true ? "granted" : "denied";
  } catch {
    return "needs-grant";
  }
}

export async function access(tab: TargetTab, signal?: AbortSignal): Promise<Access> {
  if (!tab.url) return "needs-grant";
  if (!site(tab.url)) return "unsupported";
  return withDeadline(() => probe(tab.tabId), signal).catch(() => "denied" as const);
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

export const withoutHash = (url: string) => url.split("#", 1)[0];

export async function loadTab(
  { tabId, url }: { tabId: number; url: string },
  windowId: number,
  signal: AbortSignal,
): Promise<"ready" | "changed" | "timeout" | "injection-failed"> {
  const tab = await browser.tabs.get(tabId).catch(() => undefined);
  if (
    signal.aborted ||
    tab?.id !== tabId ||
    tab.windowId !== windowId ||
    !tab.url ||
    withoutHash(tab.url) !== withoutHash(url)
  )
    return "changed";
  const reload = tab.discarded || tab.status === "unloaded";
  if (!reload && tab.status !== "loading") return "ready";
  return new Promise((resolve) => {
    const finish = (result: "ready" | "timeout" | "injection-failed") => {
      clearTimeout(timeout);
      browser.tabs.onUpdated.removeListener(updated);
      signal.removeEventListener("abort", cancel);
      resolve(result);
    };
    const cancel = () => finish("injection-failed");
    const updated = (id: number, change: { status?: string }) => {
      if (id === tabId && change.status === "complete") finish("ready");
    };
    const timeout = setTimeout(() => finish("timeout"), PAGE_TIMEOUT_MS);
    signal.addEventListener("abort", cancel);
    browser.tabs.onUpdated.addListener(updated);
    if (reload) void browser.tabs.reload(tabId).catch(cancel);
  });
}

/** A video page's own text is its description and comments, so its captions come first. */
async function readVideo(tab: TargetTab, url: string): Promise<Snapshot | "ad" | null> {
  const { result, documentId } = await readCaptions(tab.tabId);
  if (!result.ok) return result.reason === "ad" ? "ad" : null;
  if (!documentId) return null;
  const { captions } = result;
  const doc = toVideoDoc({ ...captions, title: captions.title || (tab.title ?? "") }, url);
  return { doc, documentId };
}

export async function read(
  tab: TargetTab,
  signal: AbortSignal,
  options?: { article: true },
): Promise<ReadOutcome> {
  if (signal.aborted) return { ok: false, reason: "cancelled" };
  const { url } = tab;
  if (!url || !site(url)) return { ok: false, reason: "no-access" };
  let navigated = false;
  const updated = (tabId: number, change: { url?: string; status?: string }) => {
    if (tabId === tab.tabId && (change.url !== undefined || change.status === "loading")) {
      navigated = true;
    }
  };
  browser.tabs.onUpdated.addListener(updated);
  try {
    const result = await withDeadline(async (deadline) => {
      if (!options?.article && matchVideo(url)) {
        const video = await readVideo(tab, url);
        deadline.throwIfAborted();
        if (video) return video;
      }
      try {
        return await browser.scripting.executeScript({
          target: { tabId: tab.tabId },
          files: [options?.article ? "/article.js" : "/reader.js"],
        });
      } catch {
        deadline.throwIfAborted();
        if (navigated) return "navigated" as const;
        return (await probe(tab.tabId)) === "granted"
          ? ("injection-failed" as const)
          : ("no-access" as const);
      }
    }, signal);
    if (signal.aborted) return { ok: false, reason: "cancelled" };
    if (navigated) return { ok: false, reason: "navigated" };
    if (typeof result === "string") return { ok: false, reason: result };
    if ("doc" in result) return { ok: true, snapshot: result };
    const [main] = result;
    const parsed = readResultSchema.safeParse(main?.result);
    if (!main?.documentId || !parsed.success) return { ok: false, reason: "injection-failed" };
    if (!parsed.data.ok) return { ok: false, reason: "empty" };
    if (withoutHash(parsed.data.doc.url) !== withoutHash(url)) {
      return { ok: false, reason: "navigated" };
    }
    return { ok: true, snapshot: { doc: parsed.data.doc, documentId: main.documentId } };
  } catch (error) {
    if (signal.aborted) return { ok: false, reason: "cancelled" };
    if (navigated) return { ok: false, reason: "navigated" };
    return { ok: false, reason: error === timedOut ? "timeout" : "injection-failed" };
  } finally {
    browser.tabs.onUpdated.removeListener(updated);
  }
}

export function matchesPage(
  tab: Browser.tabs.Tab | undefined,
  windowId: number,
  expected: TargetTab,
) {
  return (
    tab?.id === expected.tabId &&
    tab.windowId === windowId &&
    !tab.discarded &&
    tab.status !== "unloaded" &&
    !!tab.url &&
    !!expected.url &&
    withoutHash(tab.url) === withoutHash(expected.url)
  );
}

async function connectHighlight(tab: TargetTab, documentId: string | null, signal: AbortSignal) {
  if (!tab.url || !site(tab.url)) return;
  const [active] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!active) return;
  const { tabId } = tab;
  const source = active.id === tabId ? active : await browser.tabs.get(tabId);
  if (!matchesPage(source, active.windowId, tab)) return;
  if (active.id !== tabId) {
    signal.throwIfAborted();
    const activated = await browser.tabs.update(tabId, { active: true });
    if (!matchesPage(activated, active.windowId, tab)) return;
  }
  signal.throwIfAborted();
  const target = documentId ? { tabId, documentIds: [documentId] } : { tabId };
  const [main] = await browser.scripting.executeScript({ target, files: ["/highlight.js"] });
  signal.throwIfAborted();
  if (!main?.documentId || (documentId && documentId !== main.documentId)) return;
  return browser.tabs.connect(tabId, { name: HIGHLIGHT_PORT, documentId: main.documentId });
}

const highlightResult = schema.enum(["shown", "not-found", "ambiguous"]);

async function highlight(
  tab: TargetTab,
  documentId: string | null,
  anchor: TextAnchor,
  lifetime: AbortController,
): Promise<HighlightOutcome> {
  try {
    const outcome = await withDeadline(async (signal): Promise<HighlightOutcome> => {
      const port = await connectHighlight(tab, documentId, signal);
      if (!port) return "gone";
      return new Promise<HighlightOutcome>((resolve) => {
        const disconnect = () => port.disconnect();
        lifetime.signal.addEventListener("abort", disconnect, { once: true });
        port.onDisconnect.addListener(() => {
          lifetime.signal.removeEventListener("abort", disconnect);
          resolve("gone");
        });
        const receive = (message: unknown) => {
          port.onMessage.removeListener(receive);
          resolve(highlightResult.safeParse(message).data ?? "gone");
        };
        port.onMessage.addListener(receive);
        port.postMessage(anchor);
      });
    }, lifetime.signal);
    if (outcome !== "shown") lifetime.abort();
    return outcome;
  } catch {
    lifetime.abort();
    return documentId ? "gone" : "not-found";
  }
}

async function seek({ tabId }: TargetTab, videoUrl: string, seconds: number) {
  const video = matchVideo(videoUrl);
  try {
    const [active] = await browser.tabs.query({ active: true, currentWindow: true });
    const tab = await browser.tabs.get(tabId);
    const now = matchVideo(tab.url ?? "");
    if (!video || !now || videoKey(now) !== videoKey(video) || tab.windowId !== active?.windowId)
      return "gone";
    if (!tab.active) await browser.tabs.update(tabId, { active: true });
    const [main] = await browser.scripting.executeScript({
      target: { tabId },
      args: [PLAYING_VIDEO, seconds],
      func: (selector: string, seconds: number) => {
        const player = document.querySelector<HTMLVideoElement>(selector);
        if (player) player.currentTime = seconds;
        return !!player;
      },
    });
    return main?.result ? "shown" : "gone";
  } catch {
    return "gone";
  }
}

const selectionText = schema.string().check(schema.maxLength(EXCERPT_CHARS + 1));

function watchSelection({ tabId }: TargetTab, callback: (selection: PageSelection | null) => void) {
  let port: Port | undefined;
  let stopped = false;
  const end = () => {
    if (!stopped) callback(null);
    stopped = true;
  };
  async function connect() {
    const [main] = await browser.scripting.executeScript({
      target: { tabId },
      files: ["/selection.js"],
    });
    if (stopped) return;
    const documentId = main?.documentId;
    if (!documentId) return end();
    port = browser.tabs.connect(tabId, { name: SELECTION_PORT, documentId });
    port.onDisconnect.addListener(end);
    port.onMessage.addListener((message: unknown) => {
      const text = selectionText.safeParse(message);
      if (!stopped && text.success) callback({ text: text.data, documentId });
    });
  }
  void connect().catch(end);
  return () => {
    stopped = true;
    port?.disconnect();
  };
}

export function onAccessRevoked(callback: (origin: string) => void) {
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
  let showing: { origin: string | null; controller: AbortController } | undefined;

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
      showing?.controller.abort();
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
    seek,
    watchSelection,
    highlight(tab, documentId, anchor) {
      showing?.controller.abort();
      showing = { origin: originOf(tab.url), controller: new AbortController() };
      return highlight(tab, documentId, anchor, showing.controller);
    },
    onAccessRevoked(callback) {
      return onAccessRevoked((origin) => {
        if (showing?.origin === origin) showing.controller.abort();
        callback(origin);
      });
    },
  };
}
