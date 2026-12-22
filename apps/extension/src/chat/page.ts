import type { ChatDataParts, Citation, Excerpt, Source } from "@sidesloth/core";
import { anchorOf } from "@sidesloth/perception/selection";
import { onSettled, type StoreSetter } from "solid-js";
import { browser } from "wxt/browser";
import { conversationKey } from "../platform/chat-store";
import {
  type HighlightOutcome,
  loadTab,
  originOf,
  type PageAccess,
  type PageSelection,
  site,
  type TargetTab,
} from "../platform/page-access";
import type { ChatState, CitationOutcome, DocState } from "./types";

const noAccess = (tab: TargetTab): DocState => ({
  status: "no-access",
  how: tab.url ? "grant-button" : "click-toolbar",
});

const outcomeOf = (
  result: HighlightOutcome,
  documentId: string | null,
  excerpt: string,
): CitationOutcome => {
  if (result === "shown") return result;
  if (result === "gone" || (!documentId && result === "not-found"))
    return { fallback: "content-changed", excerpt };
  return { fallback: result, excerpt };
};

/** Page reads have a separate lifetime from the conversation and its subscription. */
export function createPage(page: PageAccess, setState: StoreSetter<ChatState>) {
  let target: TargetTab | null = null;
  let access: ChatState["access"] = "checking";
  let doc: DocState = { status: "idle" };
  let readController: AbortController | undefined;
  let generation = 0;
  let probe = 0;
  let selection: PageSelection | null = null;
  let watched: { tabId: number; stop: () => void } | undefined;

  function setSelection(next: PageSelection | null) {
    selection = next;
    setState((s) => {
      s.selection = next;
    });
  }

  function unwatch() {
    watched?.stop();
    watched = undefined;
    setSelection(null);
  }

  // Title and loading changes arrive here too, so a live connection is kept.
  function watch(tab: TargetTab) {
    if (watched) return;
    const mine = { tabId: tab.tabId, stop: () => {} };
    watched = mine;
    mine.stop = page.watchSelection(tab, (next) => {
      if (watched !== mine) return;
      if (!next) watched = undefined;
      setSelection(next?.text ? next : null);
    });
  }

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
    if (tab?.tabId !== watched?.tabId) unwatch();
    target = tab;
    setState((s) => {
      s.target = tab;
    });
    if (!tab) return;
    const mine = ++probe;
    void page.access(tab).then((result) => {
      if (mine !== probe) return;
      if (result === "granted") watch(tab);
      else unwatch();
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
      unwatch();
      show(noAccess(target), "needs-grant");
    });
    return () => {
      cancel();
      watched?.stop();
      watched = undefined;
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
    const { excerpt, anchor, time } = citation;
    // Answer sources name the exact tab and document. Outline links refer to our current snapshot.
    const tab = "tabId" in citation ? citation : page.current();
    if (tab && time) {
      const result = await page.seek(tab, citation.url, time.start);
      return result === "shown" ? result : { fallback: "other-page", excerpt };
    }
    if (!tab?.url || conversationKey(tab.url) !== conversationKey(citation.url)) {
      return { fallback: "other-page", excerpt };
    }
    const documentId =
      "documentId" in citation
        ? citation.documentId
        : doc.status === "ready" && doc.snapshot.doc.snapshotId === citation.snapshotId
          ? doc.snapshot.documentId
          : null;
    return outcomeOf(await page.highlight(tab, documentId, anchor), documentId, excerpt);
  }

  async function openExcerpt(excerpt: Excerpt): Promise<CitationOutcome> {
    const { documentId, text } = excerpt;
    return outcomeOf(await page.highlight(excerpt, documentId, anchorOf(text)), documentId, text);
  }

  /** The selected text with the page it is on, as an excerpt that has no number yet. */
  function selected(): Omit<Excerpt, "n"> | null {
    if (!selection || !target?.url) return null;
    const { tabId, url, title } = target;
    return { ...selection, tabId, url, title: title ?? "" };
  }

  return { grant, read, openCitation, openExcerpt, selected };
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
  const result = await loadTab({ tabId, url }, windowId, signal);
  return result === "ready" || result === "timeout";
}
