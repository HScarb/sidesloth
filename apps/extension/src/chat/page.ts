import type { ChatDataParts, Citation, Source } from "@sidesloth/core";
import { onSettled, type StoreSetter } from "solid-js";
import { browser } from "wxt/browser";
import { conversationKey } from "../platform/chat-store";
import { PAGE_TIMEOUT_MS } from "../platform/highlight-handler";
import {
  originOf,
  type PageAccess,
  site,
  type TargetTab,
  withoutHash,
} from "../platform/page-access";
import type { ChatState, CitationOutcome, DocState } from "./types";

const noAccess = (tab: TargetTab): DocState => ({
  status: "no-access",
  how: tab.url ? "grant-button" : "click-toolbar",
});

/** Page reads have a separate lifetime from the conversation and its subscription. */
export function createPage(page: PageAccess, setState: StoreSetter<ChatState>) {
  let target: TargetTab | null = null;
  let access: ChatState["access"] = "checking";
  let doc: DocState = { status: "idle" };
  let readController: AbortController | undefined;
  let generation = 0;
  let probe = 0;

  function show(next: DocState, permission = access) {
    doc = next;
    access = permission;
    setState((s) => {
      s.doc = next;
      s.access = permission;
    });
  }

  function cancel() {
    generation++;
    probe++;
    readController?.abort();
  }

  function onTarget(tab: TargetTab | null) {
    if (tab?.tabId !== target?.tabId || tab?.url !== target?.url) {
      cancel();
      show({ status: "idle" }, "checking");
    }
    target = tab;
    setState((s) => {
      s.target = tab;
    });
    if (!tab) return;
    const mine = ++probe;
    void page.access(tab).then((result) => {
      if (mine !== probe) return;
      if (result === "unsupported") show({ status: "failed", reason: "unsupported" }, result);
      else if (result === "granted" && doc.status === "no-access") show({ status: "idle" }, result);
      else show(doc, result);
    });
  }

  onSettled(() => {
    const unsubscribe = page.onTargetChange(onTarget);
    const unrevoke = page.onAccessRevoked((origin) => {
      if (!target || originOf(target.url) !== origin) return;
      cancel();
      show(noAccess(target), "needs-grant");
    });
    return () => {
      cancel();
      unsubscribe();
      unrevoke();
    };
  });

  async function grant() {
    const tab = page.current();
    if (!tab || access === "unsupported") return false;
    if (!tab.url) {
      show(noAccess(tab), "needs-grant");
      return false;
    }
    if (access === "granted") return true;
    const mine = generation;
    // Stay in the click's user gesture: no storage or command await before this call.
    const permission = await page.requestAccess(tab);
    if (mine !== generation) return false;
    probe++;
    const granted = permission === "granted";
    show(granted ? { status: "idle" } : noAccess(tab), permission);
    return granted;
  }

  async function read() {
    const tab = page.current();
    const mine = generation;
    if (!tab || !(await grant()) || mine !== generation) return;
    readController?.abort();
    const controller = new AbortController();
    readController = controller;
    show({ status: "reading" });
    const result = await page.read(tab, controller.signal);
    if (controller.signal.aborted) return;
    if (result.ok) show({ status: "ready", snapshot: result.snapshot });
    else if (result.reason === "no-access") show(noAccess(tab), "needs-grant");
    else if (result.reason === "cancelled") show({ status: "idle" });
    else show({ status: "failed", reason: result.reason });
  }

  async function openCitation(citation: Citation | Source): Promise<CitationOutcome> {
    const { excerpt, anchor } = citation;
    // Answer sources name the exact tab and document. Outline links refer to our current snapshot.
    const tab = "tabId" in citation ? citation : page.current();
    if (!tab?.url || conversationKey(tab.url) !== conversationKey(citation.url)) {
      return { fallback: "other-page", excerpt };
    }
    const documentId =
      "documentId" in citation
        ? citation.documentId
        : doc.status === "ready" && doc.snapshot.doc.snapshotId === citation.snapshotId
          ? doc.snapshot.documentId
          : null;
    const result = await page.highlight(tab, documentId, anchor);
    if (result === "shown") return result;
    if (result === "gone" || (!documentId && result === "not-found")) {
      return { fallback: "content-changed", excerpt };
    }
    return { fallback: result, excerpt };
  }

  return { grant, read, openCitation };
}

/** A granted permission or a user-requested load precedes the background's approval. */
export async function allowPage(
  page: ChatDataParts["approval"],
  windowId: number,
  signal: AbortSignal,
) {
  const { tabId, url } = page;
  const origin = site(url);
  if (!origin) return false;
  if (page.reason === "grant") {
    return browser.permissions.request({ origins: [`${origin}/*`] });
  }
  const tab = await browser.tabs.get(tabId);
  if (
    signal.aborted ||
    tab.windowId !== windowId ||
    !tab.url ||
    withoutHash(tab.url) !== withoutHash(url)
  )
    return false;
  // Never reload an already live page: it could have unsaved edits or resubmit a form.
  const reload = tab.discarded || tab.status === "unloaded";
  if (!reload && tab.status !== "loading") return true;
  return new Promise<boolean>((resolve) => {
    const finish = (allowed: boolean) => {
      clearTimeout(timeout);
      browser.tabs.onUpdated.removeListener(updated);
      signal.removeEventListener("abort", cancel);
      resolve(allowed);
    };
    const cancel = () => finish(false);
    const updated = (id: number, change: { status?: string }) => {
      if (id === tabId && change.status === "complete") finish(true);
    };
    const timeout = setTimeout(() => finish(true), PAGE_TIMEOUT_MS);
    signal.addEventListener("abort", cancel);
    browser.tabs.onUpdated.addListener(updated);
    if (reload) void browser.tabs.reload(tabId).catch(cancel);
  });
}
