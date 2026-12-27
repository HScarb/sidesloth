import { matchVideo } from "@sidesloth/adapters";
import { browser } from "wxt/browser";
import { site } from "../platform/page-access";
import type { Failure } from "./protocol";

export type Target = {
  tabId: number;
  windowId: number;
  documentId: string;
  url: string;
  origin: string;
  pattern: string;
  reloadAllowed: boolean;
};

/** Inspect and reconfirm the actual top document without querying its contents. */
export async function target(
  windowId: number,
  signal: AbortSignal,
  expected?: Target,
  mode: "start" | "resume" | "navigate" | "network" = "start",
): Promise<Target | Failure> {
  const active = mode === "start" || mode === "network";
  const [win, tab] = await Promise.all([
    browser.windows.get(windowId),
    expected && !active
      ? browser.tabs.get(expected.tabId)
      : browser.tabs.query({ windowId, active: true }).then(([active]) => active),
  ]);
  const url = tab?.url;
  const origin = url && site(url);
  if (
    win.type !== "normal" ||
    win.incognito ||
    !tab?.id ||
    (active && !tab.active) ||
    tab.windowId !== windowId ||
    tab.incognito ||
    tab.discarded ||
    tab.status !== "complete" ||
    tab.pendingUrl ||
    !url ||
    !origin ||
    origin.length > 512
  )
    return "unavailable";
  if (
    expected &&
    (windowId !== expected.windowId ||
      tab.id !== expected.tabId ||
      (mode !== "navigate" && origin !== expected.origin))
  )
    return "changed";
  const { protocol, hostname } = new URL(origin);
  // Chromium match patterns do not isolate ports. The timeline compares full origins too.
  const pattern = `${protocol}//${hostname}/*`;
  const granted = await browser.permissions.contains({
    origins: [pattern],
    ...(mode !== "network" && { permissions: ["webRequest"] }),
  });
  if (!granted) return "permission";
  signal.throwIfAborted();
  const [frame] = await browser.scripting.executeScript({
    target: { tabId: tab.id },
    args: [url],
    func: (expected: string) => (location.href === expected ? "ready" : "changed"),
  });
  signal.throwIfAborted();
  if (frame?.frameId !== 0 || !frame.documentId || frame.result !== "ready") return "changed";
  if (
    (mode === "resume" || (mode === "network" && expected)) &&
    frame.documentId !== expected?.documentId
  )
    return "changed";
  return {
    tabId: tab.id,
    windowId,
    documentId: frame.documentId,
    url,
    origin,
    pattern,
    reloadAllowed: !matchVideo(url),
  };
}
