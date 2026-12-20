// The side panel's deep module: the UI reads state and calls these methods,
// and everything else (reading the page, the access prompt, run numbers,
// streaming, cancellation, revocation, citations) happens here.
//
// Every async step belongs to a run. Starting a new summary or question,
// stopping, switching tabs or losing access starts a new run and aborts the
// old one; anything the old run produces later is dropped.
//
// Store writes become readable only after the next microtask, so this module
// never reads back what it just wrote: the current target, the doc state and
// the message being streamed are kept as plain values, and every save uses
// the message in hand. That also keeps store proxies out of what is saved.
import type { AnswerEvent, Citation, Turn } from "@sidesloth/core";
import { createStore, onSettled } from "solid-js";
import { conversationKey } from "../platform/chat-store";
import { originOf, type Snapshot, type TargetTab } from "../platform/page-access";
import type { PanelErrorKind } from "../ui/errors";
import { createFrameBuffer } from "./stream-text";
import type { ChatDeps, ChatState, CitationOutcome, DocState, Message } from "./types";

const SNAPSHOTS = 3;

/** Panels hear on this channel that another panel deleted every chat. */
const CHATS_CHANNEL = "sidesloth-chats";

/** Streaming messages are saved at most this often; the final state is saved at once. */
const SAVE_EVERY_MS = 1000;

const sameTarget = (a: TargetTab | null, b: TargetTab | null) =>
  a?.tabId === b?.tabId && a?.url === b?.url;

type Save = { at: number; timer: ReturnType<typeof setTimeout> | null; latest: Message | null };

export function createChat(deps: ChatDeps) {
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  // Strictly increasing, so a question and its answer made in the same millisecond keep their order.
  let lastCreated = 0;
  const created = () => {
    lastCreated = Math.max(now(), lastCreated + 1);
    return lastCreated;
  };
  const [state, setState] = createStore<ChatState>({
    target: null,
    access: "checking",
    doc: { status: "idle" },
    messages: [],
    streaming: null,
    error: null,
  });
  let doc: DocState = { status: "idle" };
  // Assigning in the draft replaces the doc state whole, so no field of the
  // previous state (such as a snapshot) survives into the next.
  const setDoc = (next: DocState) => {
    doc = next;
    setState((s) => {
      s.doc = next;
    });
  };
  const setAccess = (access: ChatState["access"]) =>
    setState((s) => {
      s.access = access;
    });
  const setError = (error: PanelErrorKind | null) =>
    setState((s) => {
      s.error = error;
    });
  const setStreaming = (streaming: ChatState["streaming"]) =>
    setState((s) => {
      s.streaming = streaming;
    });
  const saves = new Map<string, Save>();
  let target: TargetTab | null = null;
  /** The message being streamed, as last written. */
  let live: Message | null = null;
  let targetRun = 0;
  let historyLoaded: Promise<void> = Promise.resolve();
  const snapshots = new Map<string, Snapshot>();
  let run = 0;
  let accessRun = 0;
  let controller: AbortController | null = null;
  let stopStream: (() => void) | null = null;
  let channel: BroadcastChannel | null = null;

  const remember = (snapshot: Snapshot) => {
    const key = conversationKey(snapshot.doc.url);
    snapshots.delete(key);
    snapshots.set(key, snapshot);
    while (snapshots.size > SNAPSHOTS) snapshots.delete(snapshots.keys().next().value ?? "");
  };

  function persist(message: Message) {
    const entry = saves.get(message.id);
    if (entry?.timer) clearTimeout(entry.timer);
    saves.set(message.id, { at: now(), timer: null, latest: null });
    void deps.store.put(structuredClone(message)).catch(() => undefined);
  }

  /** Saves a streaming message no more than once a second; the latest version wins. */
  function persistSoon(message: Message) {
    const entry = saves.get(message.id);
    if (entry?.timer) {
      entry.latest = message;
      return;
    }
    const wait = entry ? Math.max(0, SAVE_EVERY_MS - (now() - entry.at)) : 0;
    const next: Save = { at: entry?.at ?? 0, timer: null, latest: message };
    next.timer = setTimeout(() => {
      if (next.latest) persist(next.latest);
    }, wait);
    saves.set(message.id, next);
  }

  function cancelSaves() {
    for (const entry of saves.values()) if (entry.timer) clearTimeout(entry.timer);
    saves.clear();
  }

  /** Writes the changed fields into the shown message in place, keeping its identity. */
  function showChange(id: string, change: Partial<Message>) {
    setState((s) => {
      const shown = s.messages.find((m) => m.id === id);
      if (shown) Object.assign(shown, change);
    });
  }

  /** Ends the current run: aborts its requests and marks a streaming message stopped. */
  function endRun() {
    run++;
    controller?.abort();
    controller = null;
    stopStream?.();
    stopStream = null;
    if (live) {
      const stopped: Message = { ...live, status: "stopped", updatedAt: now() };
      live = null;
      showChange(stopped.id, { status: stopped.status, updatedAt: stopped.updatedAt });
      setStreaming(null);
      persist(stopped);
    }
  }

  /** After the chats are deleted: ends the run and drops what is shown, saving nothing. */
  function forget() {
    live = null;
    endRun();
    cancelSaves();
    targetRun++;
    setStreaming(null);
    setState((s) => {
      s.messages = [];
      s.error = null;
    });
  }

  async function checkAccess(tab: TargetTab | null) {
    const mine = ++accessRun;
    setAccess(tab ? "checking" : "needs-grant");
    if (!tab) return;
    const access = await deps.page.access(tab);
    if (mine !== accessRun || !sameTarget(tab, deps.page.current())) return;
    setAccess(access);
    if (access === "unsupported") setDoc({ status: "failed", reason: "unsupported" });
  }

  async function loadConversation(tab: TargetTab) {
    const mine = ++targetRun;
    if (!tab.url) return;
    try {
      const { messages } = await deps.store.open(tab.url, tab.title ?? "");
      if (mine !== targetRun) return;
      // Keep anything added while the history was loading.
      const stored = new Set(messages.map((m) => m.id));
      setState((s) => {
        s.messages = [...messages, ...s.messages.filter((m) => !stored.has(m.id))];
      });
      void deps.store.prune().catch(() => undefined);
    } catch {
      // History that cannot be read stays empty; nothing is overwritten.
    }
  }

  function onTarget(tab: TargetTab | null) {
    const changed = !sameTarget(tab, target);
    if (changed) {
      endRun();
      cancelSaves();
    }
    target = tab;
    if (!changed) {
      setState((s) => {
        s.target = tab;
      });
    } else {
      const key = tab?.url ? conversationKey(tab.url) : null;
      const cached = key ? snapshots.get(key) : undefined;
      setState((s) => {
        s.target = tab;
        s.messages = [];
        s.error = null;
      });
      setDoc(cached ? { status: "ready", snapshot: cached } : { status: "idle" });
      if (tab) historyLoaded = loadConversation(tab);
      else targetRun++;
    }
    void checkAccess(tab);
  }

  function begin() {
    endRun();
    controller = new AbortController();
    setError(null);
    return { mine: run, signal: controller.signal };
  }

  const noAccess = (tab: TargetTab): DocState => ({
    status: "no-access",
    how: tab.url ? "grant-button" : "click-toolbar",
  });

  /**
   * The access prompt must be the first await in a click handler, so callers
   * call this before anything else and only await its result.
   */
  function gate(tab: TargetTab): Promise<boolean> {
    if (state.access === "granted") return Promise.resolve(true);
    if (!tab.url || state.access === "unsupported") {
      if (!tab.url) setDoc(noAccess(tab));
      return Promise.resolve(false);
    }
    return deps.page.requestAccess(tab).then((access) => {
      if (!sameTarget(tab, deps.page.current())) return false;
      setAccess(access);
      if (access !== "granted") setDoc(noAccess(tab));
      return access === "granted";
    });
  }

  async function snapshotFor(tab: TargetTab, mine: number, signal: AbortSignal) {
    if (
      doc.status === "ready" &&
      conversationKey(doc.snapshot.doc.url) === conversationKey(tab.url ?? "")
    ) {
      return doc.snapshot;
    }
    setDoc({ status: "reading" });
    const outcome = await deps.page.read(tab, signal);
    if (mine !== run) return null;
    if (outcome.ok) {
      remember(outcome.snapshot);
      setDoc({ status: "ready", snapshot: outcome.snapshot });
      return outcome.snapshot;
    }
    if (outcome.reason === "no-access") {
      setAccess("needs-grant");
      setDoc(noAccess(tab));
    } else if (outcome.reason === "cancelled") {
      setDoc({ status: "idle" });
    } else {
      setDoc({ status: "failed", reason: outcome.reason });
    }
    return null;
  }

  function provider():
    | { error: PanelErrorKind }
    | { config: NonNullable<ReturnType<typeof configOf>> } {
    const read = deps.settings();
    if (read.status === "unreadable") return { error: "settings-unreadable" };
    const config = configOf(read);
    return config ? { config } : { error: "no-provider" };
  }

  function addMessage(message: Omit<Message, "createdAt" | "updatedAt" | "conversationId">) {
    const full: Message = {
      ...message,
      conversationId: conversationKey(target?.url ?? ""),
      createdAt: created(),
      updatedAt: now(),
    };
    setState((s) => {
      s.messages.push(full);
    });
    persist(full);
    return full;
  }

  async function stream(events: AsyncIterable<AnswerEvent>, first: Message, mine: number) {
    let message = first;
    const update = (change: Partial<Message>) => {
      const updatedAt = now();
      message = { ...message, ...change, updatedAt };
      live = message;
      showChange(message.id, { ...change, updatedAt });
    };
    const buffer = createFrameBuffer((chunk) => {
      if (mine !== run) return;
      update({ text: message.text + chunk });
      persistSoon(message);
    }, deps.frames);
    stopStream = () => buffer.stop();
    live = message;
    setStreaming({ messageId: message.id, progress: null });
    for await (const event of events) {
      if (mine !== run) continue;
      if (event.type === "sources") update({ citations: event.sources });
      else if (event.type === "progress")
        setStreaming({ messageId: message.id, progress: { done: event.done, total: event.total } });
      else if (event.type === "text") buffer.push(event.text);
      else {
        buffer.flush();
        update({
          calls: event.calls,
          status:
            event.outcome === "success"
              ? "done"
              : event.outcome === "cancelled"
                ? "stopped"
                : "error",
          error: event.error?.kind ?? null,
        });
        live = null;
        setStreaming(null);
        stopStream = null;
        persist(message);
      }
    }
  }

  async function runFlow(kind: "summary" | "answer", question: string | null) {
    const tab = deps.page.current();
    if (!tab) return;
    const allowed = gate(tab);
    if (!(await allowed)) return;
    const { mine, signal } = begin();
    const chosen = provider();
    if ("error" in chosen) {
      setError(chosen.error);
      return;
    }
    const snapshot = await snapshotFor(tab, mine, signal);
    await historyLoaded;
    if (!snapshot || mine !== run) return;
    const history = turns(state.messages);
    if (question !== null) {
      addMessage({
        id: newId(),
        role: "user",
        kind: "question",
        text: question,
        citations: [],
        status: "done",
        error: null,
        calls: [],
      });
    }
    const answer = addMessage({
      id: newId(),
      role: "assistant",
      kind,
      text: "",
      citations: [],
      status: "streaming",
      error: null,
      calls: [],
    });
    // Live from the start, so a run ended while the flows load still marks it stopped.
    live = answer;
    const flows = await deps.flows();
    if (mine !== run) return;
    const llm = deps.llmFor(chosen.config);
    const opts = { signal, outputLang: deps.language() };
    const events =
      question === null
        ? flows.summarize(snapshot.doc, llm, opts)
        : flows.ask({ question, docs: [snapshot.doc], history }, llm, opts);
    await stream(events, answer, mine);
  }

  /** Deletes every conversation; this panel and the other open ones drop what they show. */
  async function clearAll() {
    forget();
    const cleared = deps.store.clear();
    // The next run waits until the page's conversation is opened again on the empty store.
    historyLoaded = cleared.then(
      () => (target ? loadConversation(target) : undefined),
      () => undefined,
    );
    await cleared;
    channel?.postMessage("cleared");
  }

  async function openCitation(citation: Citation): Promise<CitationOutcome> {
    const tab = deps.page.current();
    const excerpt = citation.excerpt;
    if (!tab?.url || conversationKey(tab.url) !== conversationKey(citation.url)) {
      return { fallback: "other-page", excerpt };
    }
    const shown = doc;
    const current =
      shown.status === "ready" && shown.snapshot.doc.snapshotId === citation.snapshotId;
    const result = await deps.page.highlight(
      tab,
      current ? shown.snapshot.documentId : null,
      citation.anchor,
    );
    if (result === "shown") return "shown";
    if (result === "gone" || (!current && result === "not-found"))
      return { fallback: "content-changed", excerpt };
    return { fallback: result, excerpt };
  }

  onSettled(() => {
    const unsubscribe = deps.page.onTargetChange(onTarget);
    const unrevoke = deps.page.onAccessRevoked((origin) => {
      if (originOf(target?.url ?? null) !== origin) return;
      endRun();
      accessRun++;
      setAccess("needs-grant");
      if (target) setDoc(noAccess(target));
    });
    const chats = new BroadcastChannel(CHATS_CHANNEL);
    chats.onmessage = (event) => {
      if (event.data === "cleared") forget();
    };
    channel = chats;
    return () => {
      run++;
      controller?.abort();
      stopStream?.();
      cancelSaves();
      targetRun++;
      accessRun++;
      unsubscribe();
      unrevoke();
      chats.close();
      channel = null;
    };
  });

  return {
    state,
    summarize: () => runFlow("summary", null),
    ask: (question: string) => runFlow("answer", question),
    /** Reads the page for the outline without asking a model. */
    async read() {
      const tab = deps.page.current();
      if (!tab) return;
      const allowed = gate(tab);
      if (!(await allowed)) return;
      const { mine, signal } = begin();
      await snapshotFor(tab, mine, signal);
    },
    stop: () => endRun(),
    clearAll,
    openCitation,
  };
}

export type Chat = ReturnType<typeof createChat>;

function configOf(read: ReturnType<ChatDeps["settings"]>) {
  return read.status === "ok" ? read.settings.provider : null;
}

/** Finished question and answer pairs, oldest first, for follow-up context. */
function turns(messages: readonly Message[]): Turn[] {
  const out: Turn[] = [];
  for (let i = 0; i + 1 < messages.length; i++) {
    const question = messages[i];
    const answer = messages[i + 1];
    if (question?.kind === "question" && answer?.kind === "answer" && answer.status === "done") {
      out.push({ question: question.text, answer: answer.text });
    }
  }
  return out;
}
