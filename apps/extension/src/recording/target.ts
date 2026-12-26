import { matchVideo } from "@sidesloth/adapters";
import { isBank } from "@sidesloth/core";
import { browser } from "wxt/browser";
import { site } from "../platform/page-access";
import type { Failure } from "./protocol";

// Chromium 160 may grant webRequest but not deliver events until the next session.
export const pendingGrant = "recording:restart";

export type Target = {
  tabId: number;
  windowId: number;
  documentId: string;
  url: string;
  origin: string;
  pattern: string;
  reloadAllowed: boolean;
};

export function sensitive(url: string) {
  const parsed = new URL(url);
  if (parsed.username || parsed.password || isBank(url)) return true;
  try {
    return /(?:^|[^a-z0-9])(?:auth|oauth2?|authorize|sso|login|log-in|sign-?in|sign-?up|register|password|reset-password|mfa|otp|verify|verification|checkout|banking|pay|payment[s]?|billing|wallet|card|token|access_token|id_token|code)(?:[^a-z0-9]|$)/i.test(
      decodeURIComponent(url),
    );
  } catch {
    return true;
  }
}

/** Inspect and reconfirm the actual top document. No form values leave the page. */
export async function target(
  windowId: number,
  signal: AbortSignal,
  confirmed = false,
  expected?: Target,
  resume = false,
): Promise<Target | Failure> {
  const [win, tab] = await Promise.all([
    browser.windows.get(windowId),
    expected && resume
      ? browser.tabs.get(expected.tabId)
      : browser.tabs.query({ windowId, active: true }).then(([active]) => active),
  ]);
  const url = tab?.url;
  const origin = url && site(url);
  if (
    win.type !== "normal" ||
    win.incognito ||
    !tab?.id ||
    (!resume && !tab.active) ||
    tab.windowId !== windowId ||
    tab.incognito ||
    tab.discarded ||
    tab.status !== "complete" ||
    tab.pendingUrl ||
    !url ||
    !origin
  )
    return "unavailable";
  if (
    expected &&
    (windowId !== expected.windowId || tab.id !== expected.tabId || origin !== expected.origin)
  )
    return "changed";
  if (sensitive(url)) return "sensitive";
  const { protocol, hostname } = new URL(origin);
  // Chromium match patterns do not isolate ports. The timeline compares full origins too.
  const pattern = `${protocol}//${hostname}/*`;
  const granted = await browser.permissions.contains({
    origins: [pattern],
    ...(confirmed && { permissions: ["webRequest"] }),
  });
  if (!granted) return "permission";
  signal.throwIfAborted();
  const [frame] = await browser.scripting.executeScript({
    target: { tabId: tab.id },
    args: [url],
    func: (expected: string) => {
      if (location.href !== expected) return "changed";
      return document.querySelector(
        'input[type="password"],input[autocomplete*="one-time-code" i],input[autocomplete*="cc-" i]',
      )
        ? "sensitive"
        : "ready";
    },
  });
  signal.throwIfAborted();
  if (frame?.result === "sensitive") return "sensitive";
  if (frame?.frameId !== 0 || !frame.documentId || frame.result !== "ready") return "changed";
  if (resume && frame.documentId !== expected?.documentId) return "changed";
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
