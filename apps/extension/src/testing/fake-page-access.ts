// The in-memory PageAccess for tests of createChat: tabs, access and reads are
// scripted, and every call is recorded.
import type { PageDoc, TextAnchor } from "@sidesloth/perception";
import type {
  Access,
  HighlightOutcome,
  PageAccess,
  PageSelection,
  ReadOutcome,
  TargetTab,
} from "../platform/page-access";

export type FakePage = { tab: TargetTab; access: Access; doc: PageDoc | null; documentId: string };

export function fakeDoc(
  url: string,
  texts: readonly string[] = ["Intro text", "Body text"],
): PageDoc {
  return {
    snapshotId: `snap:${url}:${texts.join("|").length}`,
    url,
    title: `Title of ${url}`,
    lang: "en",
    byline: null,
    published: null,
    chunks: texts.map((text, i) => ({
      id: `c${i + 1}`,
      headings: [`Section ${i + 1}`],
      text: `## Section ${i + 1}\n\n${text}`,
      anchor: { start: `Section ${i + 1}`, end: text },
    })),
    chars: texts.join("").length,
    scope: "full",
    truncated: false,
  };
}

export function createFakePageAccess() {
  let current: TargetTab | null = null;
  const pages = new Map<number, FakePage>();
  const targetListeners = new Set<(tab: TargetTab | null) => void>();
  const revokeListeners = new Set<(origin: string) => void>();
  const calls = {
    access: [] as TargetTab[],
    requestAccess: [] as TargetTab[],
    read: [] as { tab: TargetTab; signal: AbortSignal }[],
    seek: [] as { tab: TargetTab; seconds: number }[],
    watch: [] as { tabId: number; stopped: boolean }[],
    highlight: [] as { tab: TargetTab; documentId: string | null; anchor: TextAnchor }[],
  };
  let report: ((selection: PageSelection | null) => void) | undefined;
  /** Set to hold reads open until the test resolves them. */
  let readGate: Promise<void> | null = null;
  let highlightResult: (documentId: string | null) => HighlightOutcome = () => "shown";
  let grantOnRequest: Access = "granted";

  const adapter: PageAccess = {
    current: () => current,
    onTargetChange(callback) {
      targetListeners.add(callback);
      queueMicrotask(() => {
        if (targetListeners.has(callback)) callback(current);
      });
      return () => targetListeners.delete(callback);
    },
    async access(tab) {
      calls.access.push(tab);
      return pages.get(tab.tabId)?.access ?? "needs-grant";
    },
    requestAccess(tab) {
      calls.requestAccess.push(tab);
      const page = pages.get(tab.tabId);
      if (page) page.access = grantOnRequest;
      return Promise.resolve(grantOnRequest);
    },
    async read(tab, signal): Promise<ReadOutcome> {
      calls.read.push({ tab, signal });
      if (readGate) await readGate;
      if (signal.aborted) return { ok: false, reason: "cancelled" };
      const page = pages.get(tab.tabId);
      if (!page) return { ok: false, reason: "no-access" };
      if (page.access !== "granted") return { ok: false, reason: "no-access" };
      if (!page.doc) return { ok: false, reason: "empty" };
      return { ok: true, snapshot: { doc: page.doc, documentId: page.documentId } };
    },
    async seek(tab, videoUrl, seconds) {
      calls.seek.push({ tab, seconds });
      return pages.get(tab.tabId)?.tab.url === videoUrl ? "shown" : "gone";
    },
    watchSelection({ tabId }, callback) {
      const call = { tabId, stopped: false };
      calls.watch.push(call);
      report = callback;
      return () => {
        call.stopped = true;
      };
    },
    async highlight(tab, documentId, anchor) {
      calls.highlight.push({ tab, documentId, anchor });
      const source = pages.get(tab.tabId);
      if (!source || source.tab.url !== tab.url) return "gone";
      if (current?.tabId !== tab.tabId) {
        current = source.tab;
        for (const listener of targetListeners) listener(current);
      }
      if (documentId && source.documentId !== documentId) return "gone";
      return highlightResult(documentId);
    },
    onAccessRevoked(callback) {
      revokeListeners.add(callback);
      return () => revokeListeners.delete(callback);
    },
  };

  return {
    adapter,
    calls,
    add(page: FakePage) {
      pages.set(page.tab.tabId, page);
    },
    page: (tabId: number) => pages.get(tabId),
    switchTo(tabId: number | null) {
      current = tabId === null ? null : (pages.get(tabId)?.tab ?? null);
      for (const listener of targetListeners) listener(current);
    },
    revoke(origin: string) {
      for (const page of pages.values()) {
        if (page.tab.url && new URL(page.tab.url).origin === origin) page.access = "needs-grant";
      }
      for (const listener of revokeListeners) listener(origin);
    },
    /** The last watcher to start, so a test can also send a late message from an old one. */
    selection: () => report,
    holdReads(gate: Promise<void> | null) {
      readGate = gate;
    },
    onHighlight(fn: (documentId: string | null) => HighlightOutcome) {
      highlightResult = fn;
    },
    answerRequests(access: Access) {
      grantOnRequest = access;
    },
  };
}
