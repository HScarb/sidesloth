// The side panel's deep module: the UI reads state and calls these methods,
// and everything else (reading the page, the access prompt, run numbers,
// streaming, cancellation, revocation, citations) happens here.
//
// Every async step belongs to a run. Starting a new summary or question,
// stopping, switching tabs or losing access starts a new run and aborts the
// old one; anything the old run produces later is dropped.
import type { AnswerEvent, Citation, Turn } from "@sidesloth/core";
import { onCleanup } from "solid-js";
import { createStore, produce, reconcile } from "solid-js/store";
import { originOf, type Snapshot, type TargetTab } from "../platform/page-access";
import type { PanelErrorKind } from "../ui/errors";
import { createFrameBuffer } from "./stream-text";
import type { ChatDeps, ChatState, CitationOutcome, DocState, Message } from "./types";

const SNAPSHOTS = 3;

export const conversationKey = (url: string) => url.split("#", 1)[0] ?? url;

const sameTarget = (a: TargetTab | null, b: TargetTab | null) =>
  a?.tabId === b?.tabId && a?.url === b?.url;

export function createChat(deps: ChatDeps) {
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const [state, setState] = createStore<ChatState>({
    target: null,
    access: "checking",
    doc: { status: "idle" },
    messages: [],
    streaming: null,
    error: null,
  });
  // Store setters merge objects; a doc state is replaced whole so no field of
  // the previous state (such as a snapshot) survives into the next.
  const setDoc = (doc: DocState) => setState("doc", reconcile(doc));
  const conversations = new Map<string, Message[]>();
  const snapshots = new Map<string, Snapshot>();
  let run = 0;
  let accessRun = 0;
  let controller: AbortController | null = null;
  let stopStream: (() => void) | null = null;

  const remember = (snapshot: Snapshot) => {
    const key = conversationKey(snapshot.doc.url);
    snapshots.delete(key);
    snapshots.set(key, snapshot);
    while (snapshots.size > SNAPSHOTS) snapshots.delete(snapshots.keys().next().value ?? "");
  };

  /** Ends the current run: aborts its requests and marks a streaming message stopped. */
  function endRun() {
    run++;
    controller?.abort();
    controller = null;
    stopStream?.();
    stopStream = null;
    const streaming = state.streaming;
    if (streaming) {
      setState(
        "messages",
        (m) => m.id === streaming.messageId && m.status === "streaming",
        produce((m) => {
          m.status = "stopped";
          m.updatedAt = now();
        }),
      );
      setState("streaming", null);
    }
    saveConversation();
  }

  function saveConversation() {
    const url = state.target?.url;
    if (url) conversations.set(conversationKey(url), state.messages.slice());
  }

  async function checkAccess(tab: TargetTab | null) {
    const mine = ++accessRun;
    setState("access", tab ? "checking" : "needs-grant");
    if (!tab) return;
    const access = await deps.page.access(tab);
    if (mine !== accessRun || !sameTarget(tab, deps.page.current())) return;
    setState("access", access);
    if (access === "unsupported") setDoc({ status: "failed", reason: "unsupported" });
  }

  function onTarget(tab: TargetTab | null) {
    if (!sameTarget(tab, state.target)) {
      endRun();
      const key = tab?.url ? conversationKey(tab.url) : null;
      const cached = key ? snapshots.get(key) : undefined;
      setState({
        target: tab,
        messages: key ? (conversations.get(key) ?? []).slice() : [],
        error: null,
      });
      setDoc(cached ? { status: "ready", snapshot: cached } : { status: "idle" });
    } else {
      setState("target", tab);
    }
    void checkAccess(tab);
  }

  function begin() {
    endRun();
    controller = new AbortController();
    setState("error", null);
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
      setState("access", access);
      if (access !== "granted") setDoc(noAccess(tab));
      return access === "granted";
    });
  }

  async function snapshotFor(tab: TargetTab, mine: number, signal: AbortSignal) {
    const doc = state.doc;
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
      setState("access", "needs-grant");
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
    const url = state.target?.url ?? "";
    const full: Message = {
      ...message,
      conversationId: conversationKey(url),
      createdAt: now(),
      updatedAt: now(),
    };
    setState("messages", (messages) => [...messages, full]);
    return full.id;
  }

  async function stream(events: AsyncIterable<AnswerEvent>, messageId: string, mine: number) {
    const update = (fn: (m: Message) => void) =>
      setState(
        "messages",
        (m) => m.id === messageId,
        produce((m) => {
          fn(m);
          m.updatedAt = now();
        }),
      );
    const buffer = createFrameBuffer((chunk) => {
      if (mine === run)
        update((m) => {
          m.text += chunk;
        });
    }, deps.frames);
    stopStream = () => buffer.stop();
    setState("streaming", { messageId, progress: null });
    for await (const event of events) {
      if (mine !== run) continue;
      if (event.type === "sources")
        update((m) => {
          m.citations = event.sources;
        });
      else if (event.type === "progress")
        setState("streaming", "progress", { done: event.done, total: event.total });
      else if (event.type === "text") buffer.push(event.text);
      else {
        buffer.flush();
        update((m) => {
          m.calls = event.calls;
          m.status =
            event.outcome === "success"
              ? "done"
              : event.outcome === "cancelled"
                ? "stopped"
                : "error";
          m.error = event.error?.kind ?? null;
        });
        setState("streaming", null);
        stopStream = null;
        saveConversation();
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
      setState("error", chosen.error);
      return;
    }
    const snapshot = await snapshotFor(tab, mine, signal);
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
    const messageId = addMessage({
      id: newId(),
      role: "assistant",
      kind,
      text: "",
      citations: [],
      status: "streaming",
      error: null,
      calls: [],
    });
    const flows = await deps.flows();
    if (mine !== run) return;
    const llm = deps.llmFor(chosen.config);
    const opts = { signal, outputLang: deps.language() };
    const events =
      question === null
        ? flows.summarize(snapshot.doc, llm, opts)
        : flows.ask({ question, docs: [snapshot.doc], history }, llm, opts);
    await stream(events, messageId, mine);
  }

  async function openCitation(citation: Citation): Promise<CitationOutcome> {
    const tab = deps.page.current();
    const excerpt = citation.excerpt;
    if (!tab?.url || conversationKey(tab.url) !== conversationKey(citation.url)) {
      return { fallback: "other-page", excerpt };
    }
    const doc = state.doc;
    const current = doc.status === "ready" && doc.snapshot.doc.snapshotId === citation.snapshotId;
    const result = await deps.page.highlight(
      tab,
      current ? doc.snapshot.documentId : null,
      citation.anchor,
    );
    if (result === "shown") return "shown";
    if (result === "gone" || (!current && result === "not-found"))
      return { fallback: "content-changed", excerpt };
    return { fallback: result, excerpt };
  }

  const unsubscribe = deps.page.onTargetChange(onTarget);
  const unrevoke = deps.page.onAccessRevoked((origin) => {
    if (originOf(state.target?.url ?? null) !== origin) return;
    endRun();
    accessRun++;
    setState("access", "needs-grant");
    if (state.target) setDoc(noAccess(state.target));
  });
  onCleanup(() => {
    endRun();
    accessRun++;
    unsubscribe();
    unrevoke();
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
