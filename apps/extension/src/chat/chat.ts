// This panel selects and renders a conversation. Only the background executes
// commands and writes messages; neither navigation nor disposal stops a run.
import {
  type AgentTab,
  type ChatMessage,
  type ChatPart,
  type Excerpt,
  type Mode,
  toolFailed,
} from "@sidesloth/core";
import {
  type Effort,
  effortKey,
  findModel,
  type ModelRef,
  resolveTarget,
  toolSupport,
} from "@sidesloth/llm/settings";
import { createEffect, createStore, onSettled } from "solid-js";
import { browser } from "wxt/browser";
import * as z from "zod/mini";
import type { MarkdownDocument } from "../markdown/document";
import { panelProof } from "../network/panel-proof";
import { MAX_PAGES } from "../platform/chat-schema";
import { EXCERPT_CHARS, MAX_EXCERPTS } from "../platform/excerpt-limits";
import { openSetup } from "../platform/open-options";
import { matchesPage, site } from "../platform/page-access";
import {
  type CaptureRequest,
  type Command,
  changeSchema,
  inboxKey,
  inboxSchema,
  type Reply,
  replySchema,
  sendMessage,
} from "../platform/protocol";
import { type ModelsRead, requestOrigins, updateChoice } from "../platform/settings";
import { referenceTabs } from "../platform/tab-references";
import { msg } from "../ui/i18n";
import { videoInboxKey } from "../video/handoff";
import { createCapture } from "./capture";
import { createFiles } from "./files";
import { allowPage, createPage } from "./page";
import { createRecordingDraft } from "./recordings";
import { subscribe } from "./stream-text";
import type { ActiveRecording, ChatDeps, ChatState } from "./types";
import { createVideoDraft, sameVideo, type VideoDraft } from "./video-draft";

const PAGE_SIZE = 50;
const MODE = "panel:mode";
const modeSchema = z.enum(["qa", "agent"]);
const selectionSchema = z.string().check(z.minLength(1));

async function command(request: Command): Promise<Reply> {
  try {
    return replySchema.parse(await sendMessage("chat", request));
  } catch {
    // Never retry a send that might already have reached storage.
    return { ok: false, reason: "failed" };
  }
}

/** Unknown (undefined) is not a negative test: an untested model can still try Agent mode. */
export function supportOf(read: ModelsRead): boolean | undefined {
  if (read.status !== "ok") return undefined;
  const found = findModel(read.settings, read.choice.selected);
  if (!found) return undefined;
  return toolSupport(
    found.model,
    read.results[found.provider.id]?.models[found.model.id],
    found.provider,
  );
}

// Keep large tool results in the validated records, outside the reactive graph.
function visiblePart(part: ChatPart): ChatPart {
  if (part.type === "data-tabs") return { ...part, data: [] };
  if ("toolCallId" in part && part.state === "output-available") return { ...part, output: null };
  return part;
}

export function createChat(deps: ChatDeps) {
  const [state, setState] = createStore<ChatState>({
    target: null,
    access: "checking",
    doc: { status: "idle" },
    includePage: true,
    refs: [],
    selection: null,
    excerpts: [],
    files: [],
    addingFiles: false,
    fileNotes: [],
    capturing: false,
    mode: "qa",
    toolSupport: undefined,
    conversationId: null,
    messages: [],
    hasEarlier: false,
    history: [],
    sending: false,
    streaming: null,
    error: null,
  });
  const { selected, ...page } = createPage(deps.page, setState);
  const update = (fields: Partial<ChatState>) =>
    setState((s) => {
      Object.assign(s, fields);
    });
  const files = createFiles(update);
  const video = createVideoDraft(update);
  let parked:
    | {
        id: string | null;
        text: string;
        refs: AgentTab[];
        excerpts: Excerpt[];
        includePage: boolean;
        video: VideoDraft | undefined;
        files: ReturnType<typeof files.park>;
      }
    | undefined;
  let windowId: number | undefined;
  const capture = createCapture({
    current: deps.page.current,
    windowId: () => windowId,
    grant: page.grant,
    files,
    update,
  });
  let ready: Promise<void> = Promise.resolve();
  let disposed = false;
  let id: string | null = null;
  let selection = new AbortController();
  let readNumber = 0;
  let limit = PAGE_SIZE;
  let messages: ChatMessage[] = [];
  function toolPart(messageId: string, toolCallId: string) {
    const message = messages.find((message) => message.id === messageId);
    return message?.parts.find((part) => "toolCallId" in part && part.toolCallId === toolCallId);
  }
  let detach: (() => void) | undefined;
  let sending = false;
  let includePage = true;
  let pageChoice = 0;
  let restorePage = false;
  // Bind opened versions to this selection without retaining their contents.
  let documents = new WeakSet<MarkdownDocument>();
  let refs: AgentTab[] = [];
  let receivedAt = 0;
  let excerpts: Excerpt[] = [];
  let mode: Mode = "qa";
  let support: boolean | undefined;
  let modeRead = 0;
  let historyOpen = false;
  let historyRead = 0;
  let recordingsRead = 0;
  const recording = createRecordingDraft(
    deps,
    (draft) => update({ recording: draft }),
    setIncludePage,
    () => (support === false ? "qa" : mode),
    () => sending || disposed,
  );

  function setIncludePage(include: boolean) {
    if (include && refs.length >= MAX_PAGES) return;
    pageChoice++;
    restorePage = false;
    includePage = include;
    update({ includePage });
  }

  async function loadMarkdown(key: string): Promise<MarkdownDocument | null> {
    const { signal } = selection;
    if (!id || signal.aborted) return null;
    try {
      const [blob, { loadDocument }] = await Promise.all([
        deps.store.file(key, { conversationId: id, kind: "markdown" }),
        import("../markdown/document"),
      ]);
      if (signal.aborted) return null;
      const file = await loadDocument(blob, key);
      if (!file || signal.aborted) return null;
      documents.add(file);
      return file;
    } catch {
      return null;
    }
  }

  async function attachMarkdown(file: MarkdownDocument) {
    const { signal } = selection;
    if (sending || signal.aborted || !documents.has(file)) return false;
    const { id: markdownId, name } = file.ref;
    const attached = () => files.list().some((item) => item.markdownId === markdownId);
    if (attached()) return true;
    const choice = pageChoice;
    await files.add([
      {
        name,
        markdownId,
        prepare: async (room) =>
          (await import("./prepare-file")).prepareFile(new File([file.markdown], name), room),
      },
    ]);
    if (signal.aborted || !attached()) return false;
    if (choice === pageChoice && includePage) {
      setIncludePage(false);
      restorePage = true;
    }
    return true;
  }

  function setRefs(next: AgentTab[]) {
    refs = next;
    update({ refs });
  }

  function removeRef(tabId: number) {
    if (sending) return;
    setRefs(refs.filter((ref) => ref.tabId !== tabId));
  }

  function setExcerpts(next: Excerpt[]) {
    excerpts = next;
    update({ excerpts });
  }

  function addExcerpt(source: Omit<Excerpt, "n">) {
    const room = EXCERPT_CHARS - excerpts.reduce((sum, { text }) => sum + text.length, 0);
    // Never end on half of a surrogate pair.
    const text = source.text.slice(0, room).replace(/[\uD800-\uDBFF]$/, "");
    if (excerpts.length >= MAX_EXCERPTS || !text) return update({ error: "excerpts-full" });
    // Numbers stay when another excerpt is removed: the reader may already have typed them.
    setExcerpts([...excerpts, { ...source, text, n: (excerpts.at(-1)?.n ?? 0) + 1 }]);
    update({ error: text.length < source.text.length ? "excerpts-cut" : null });
  }

  function receive(value: unknown) {
    const parsed = inboxSchema.safeParse(value);
    if (disposed || windowId === undefined || !parsed.success) return;
    const { at, ...source } = parsed.data;
    // The first read and the change event can both bring the same one.
    if (at <= receivedAt) return;
    receivedAt = at;
    void browser.storage.session.remove(inboxKey(windowId)).catch(() => undefined);
    if (source.text) addExcerpt({ ...source, documentId: null });
    else update({ error: "excerpts-editable" });
  }

  /** Restoring the conversation clears the excerpts, so this comes after it. */
  async function openInbox() {
    await ready;
    if (windowId === undefined) return;
    const key = inboxKey(windowId);
    const other = videoInboxKey(windowId);
    const { signal } = selection;
    const stored = await browser.storage.session.get([key, other]);
    if (signal.aborted) return;
    receive(stored[key]);
    await video.receive(stored[other], windowId, signal);
  }

  async function listRefs(signal: AbortSignal) {
    const mine = selection;
    await ready;
    if (mine.signal.aborted || signal.aborted || windowId === undefined) return [];
    const tabs = await referenceTabs(windowId).catch(() => null);
    if (mine.signal.aborted || signal.aborted) return [];
    if (!tabs) {
      update({ error: "tabs-unavailable" });
      return [];
    }
    if (!sending && refs.length)
      setRefs(refs.map((ref) => tabs.find((tab) => tab.tabId === ref.tabId) ?? ref));
    return tabs;
  }

  async function grantRef(tab: AgentTab) {
    const origin = site(tab.url);
    if (!origin) return false;
    const mine = selection;
    const granted = await requestOrigins([origin]);
    if (mine.signal.aborted || sending) return false;
    update({ error: granted ? null : "tabs-denied" });
    if (granted)
      setRefs(refs.map((ref) => (site(ref.url) === origin ? { ...ref, access: "granted" } : ref)));
    return granted;
  }

  async function toggleRef(tab: AgentTab) {
    if (sending || tab.access === "unsupported") return false;
    const current = tab.tabId === deps.page.current()?.tabId;
    if (current ? includePage : refs.some((ref) => ref.tabId === tab.tabId)) {
      if (current) setIncludePage(false);
      removeRef(tab.tabId);
      return true;
    }
    const mine = selection;
    if (tab.access === "needs-grant" && !(await grantRef(tab))) return false;
    if (mine.signal.aborted || sending) return false;
    const active = deps.page.current()?.tabId;
    const others = refs.filter((ref) => ref.tabId !== active);
    if (others.length + Number(includePage) >= MAX_PAGES) return false;
    if (tab.tabId === active) {
      setRefs(others);
      setIncludePage(true);
    } else if (!others.some((ref) => ref.tabId === tab.tabId)) {
      const kept = refs.length + Number(includePage) < MAX_PAGES ? refs : others;
      setRefs([...kept, { ...tab, access: "granted" }]);
    }
    return true;
  }

  async function activateRef(tabId: number) {
    const mine = selection;
    const tab = await browser.tabs.get(tabId).catch(() => undefined);
    if (mine.signal.aborted) return;
    if (
      tab &&
      tab.windowId === windowId &&
      (await browser.tabs.update(tabId, { active: true }).catch(() => null))
    )
      return;
    if (!mine.signal.aborted) update({ error: "tabs-unavailable" });
  }

  function showMode(preference: Mode) {
    mode = preference;
    update({ mode: support === false ? "qa" : mode, toolSupport: support });
  }

  createEffect(
    () => supportOf(deps.models()),
    (value) => {
      support = value;
      showMode(mode);
    },
  );

  function disconnect() {
    detach?.();
    detach = undefined;
  }

  function reset(next: string | null) {
    selection.abort();
    video.dismiss();
    video.attach();
    recording.clear();
    selection = new AbortController();
    disconnect();
    readNumber++;
    id = next;
    messages = [];
    limit = PAGE_SIZE;
    sending = false;
    includePage = true;
    restorePage = false;
    documents = new WeakSet();
    refs = [];
    excerpts = [];
    capture.stop();
    files.clear();
    update({
      conversationId: id,
      messages: [],
      hasEarlier: false,
      streaming: null,
      error: null,
      sending,
      includePage,
      refs,
      excerpts,
    });
  }

  function discardParked() {
    parked?.files.discard();
    parked = undefined;
    update({ parked: false });
  }

  function takeVideo(text: string, park: boolean) {
    const next = video.offer();
    if (!next || disposed || sending || files.busy() || recording.current() || state.capturing)
      return false;
    if (!sameVideo(next, deps.page.current())) {
      video.dismiss();
      update({ error: "video-changed" });
      return false;
    }
    if (park) {
      if (parked) return false;
      parked = {
        id,
        text,
        refs,
        excerpts,
        includePage,
        video: video.current(),
        files: files.park(),
      };
      reset(null);
      update({ parked: true });
      void remember();
    } else {
      if (id || text || refs.length || excerpts.length || files.list().length || video.current())
        return false;
      video.dismiss();
      setIncludePage(true);
    }
    video.attach(next);
    update({ error: null });
    return true;
  }

  function returnToDraft() {
    if (
      !parked ||
      sending ||
      files.busy() ||
      recording.current() ||
      state.capturing ||
      refs.length ||
      excerpts.length ||
      files.list().length
    )
      return;
    const old = parked;
    parked = undefined;
    reset(old.id);
    update({ parked: false });
    setRefs(old.refs);
    setExcerpts(old.excerpts);
    setIncludePage(old.includePage);
    old.files.restore();
    video.attach(old.video);
    void remember();
    void reload();
    return old.text;
  }

  async function remember() {
    if (windowId === undefined) return;
    const key = `panel:conversation:${windowId}`;
    const mine = selection;
    try {
      if (id) await browser.storage.session.set({ [key]: id });
      else await browser.storage.session.remove(key);
    } catch {
      if (!mine.signal.aborted) update({ error: "history-error" });
    }
  }

  async function selectConversation(next: string | null) {
    reset(next);
    await Promise.all([remember(), reload()]);
  }

  async function reload(endedRunId?: string) {
    if (!id) return;
    const mine = ++readNumber;
    try {
      const record = await deps.store.get(id, limit);
      if (mine !== readNumber) return;
      if (!record) return selectConversation(null);
      // Loading older turns must not rewind a live answer to its last checkpoint.
      const answer = record.messages.at(-1);
      const meta = answer?.metadata;
      const running = meta && "turn" in meta && meta.turn.status === "running" ? meta : null;
      // An idle worker and an unchanged running checkpoint disagree. Do not
      // wake the worker in a loop if committing the final state failed.
      if (running && running.runId === endedRunId) {
        update({ streaming: null, error: "history-error" });
        return;
      }
      const last = messages.at(-1);
      const live =
        detach &&
        running &&
        last &&
        "runId" in last.metadata &&
        last.metadata.runId === running.runId;
      // Only the last turn can change. Prepending older rows must not reparse
      // all the Markdown already on screen or rewind a live subscription.
      const added = record.messages.length - messages.length;
      const prepend = added > 0 && last && answer?.id === last.id;
      messages = live ? record.messages.with(-1, last) : record.messages;
      const visible = (m: ChatMessage) => ({ ...m, parts: m.parts.map(visiblePart) });
      setState((s) => {
        if (prepend) {
          s.messages.unshift(...messages.slice(0, added).map(visible));
          if (!live && answer) s.messages[s.messages.length - 1] = visible(answer);
        } else {
          s.messages = messages.map(visible);
        }
        s.hasEarlier = record.total > messages.length;
        if (!live)
          s.streaming = running && answer ? { messageId: answer.id, progress: null } : null;
      });
      if (live) return;
      disconnect();
      if (!running || !answer) return;
      detach = subscribe(
        id,
        answer.id,
        running.runId,
        (value, progress) => {
          messages[messages.length - 1] = value;
          const parts = value.parts.map(visiblePart);
          setState((s) => {
            const shown = s.messages.at(-1);
            if (shown) {
              shown.parts = parts;
              shown.metadata = value.metadata;
            }
            s.streaming = { messageId: value.id, progress };
          });
        },
        () => {
          disconnect();
          void reload(running.runId);
        },
        deps.frames,
      );
    } catch {
      if (mine === readNumber) update({ error: "history-error" });
    }
  }

  async function restore() {
    const mine = selection;
    try {
      windowId = (await browser.windows.getCurrent()).id;
      if (disposed || windowId === undefined) return;
      if (mine !== selection) return remember();
      const key = `panel:conversation:${windowId}`;
      const stored = (await browser.storage.session.get(key))[key];
      if (mine.signal.aborted || stored === undefined) return;
      id = selectionSchema.parse(stored);
      update({ conversationId: id });
      await reload();
    } catch {
      if (!mine.signal.aborted) update({ error: "history-error" });
    }
  }

  // Lock before requesting permissions so two clicks cannot race the same draft or conversation.
  async function withSend(action: () => Promise<boolean>) {
    const { signal } = selection;
    if (sending || signal.aborted) return false;
    sending = true;
    update({ sending, error: null });
    try {
      return await action();
    } catch {
      if (!signal.aborted) update({ error: "not-sent" });
      return false;
    } finally {
      if (!signal.aborted) {
        sending = false;
        update({ sending });
      }
    }
  }

  function accepted(reply: Reply, destination: string) {
    if (!reply.ok) {
      update({ error: reply.reason === "failed" ? "not-sent" : reply.reason });
      return false;
    }
    if (!id) {
      id = destination;
      update({ conversationId: id });
      void remember();
    }
    return true;
  }

  // A document task shares the send lock and conversation, never the composer's payload or cleanup.
  async function sendMarkdown(
    task:
      | { kind: "extract" }
      | {
          kind: "supplement" | "digest";
          file: MarkdownDocument;
          recipient: string;
          sections?: string[];
        },
  ) {
    const { signal } = selection;
    if (signal.aborted || detach) return false;
    const { kind } = task;
    const original = id;
    const target = kind === "digest" ? null : deps.page.current();
    const source = target?.url
      ? { tabId: target.tabId, url: target.url, title: target.title ?? "" }
      : null;
    const origin = source && site(source.url);
    if (kind !== "digest" && !origin) {
      update({ error: "tabs-unavailable" });
      return false;
    }
    if (kind !== "extract") {
      if (!documents.has(task.file) || task.recipient !== recording.recordingRecipient()?.recipient)
        return false;
      if (
        kind === "supplement" &&
        (source?.tabId !== task.file.page.tabId || source?.url !== task.file.page.url)
      ) {
        update({ error: "tabs-unavailable" });
        return false;
      }
      if (kind === "digest" && !task.sections?.length) return false;
    }
    const markdown =
      kind === "extract"
        ? undefined
        : {
            id: task.file.ref.id,
            recipient: task.recipient,
            ...(kind === "digest" && task.sections && { sections: [...task.sections] }),
          };
    return withSend(async () => {
      if (source) {
        // The background additionally pins supplement to the saved documentId.
        let revoked = false;
        const off = deps.page.onAccessRevoked((removed) => {
          if (removed === origin) revoked = true;
        });
        signal.addEventListener("abort", off);
        try {
          if (!(await page.grant()) || signal.aborted || revoked) return false;
          await ready;
          if (signal.aborted || revoked || id !== original || windowId === undefined) return false;
          const tab = await browser.tabs.get(source.tabId);
          const active = deps.page.current();
          if (signal.aborted || revoked) return false;
          if (
            !tab.active ||
            tab.pendingUrl ||
            tab.url !== source.url ||
            !matchesPage(tab, windowId, source) ||
            active?.tabId !== source.tabId ||
            active.url !== source.url
          ) {
            update({ error: "tabs-unavailable" });
            return false;
          }
        } finally {
          signal.removeEventListener("abort", off);
          off();
        }
      } else await ready;
      if (signal.aborted || id !== original || windowId === undefined || detach) return false;
      if (markdown && markdown.recipient !== recording.recordingRecipient()?.recipient)
        return false;
      const text = msg(kind === "extract" ? "md_extract" : `md_reader_ask_${kind}`);
      const parts: ChatPart[] = [{ type: "text", text }];
      if (kind === "extract" && source) parts.push({ type: "data-page", data: source });
      const destination = id ?? crypto.randomUUID();
      const reply = await command({
        type: "send",
        id: destination,
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts,
          metadata: {
            mode: "qa",
            windowId,
            kind,
            createdAt: Date.now(),
            ...(markdown && { markdown }),
          },
        },
      });
      if (signal.aborted || !accepted(reply, destination)) return false;
      await reload();
      return !signal.aborted;
    });
  }

  async function send(text: string, kind: "summary" | "question", requested?: Mode) {
    if (!text.trim() || files.busy()) return false;
    const mine = selection;
    const chosen = kind === "summary" || support === false ? "qa" : (requested ?? mode);
    const attached = kind === "summary" || includePage;
    const draft = recording.current();
    if ((kind === "summary" && draft) || !recording.valid(draft, chosen, attached)) return false;
    const active = deps.page.current();
    const held = video.current();
    if (held && (kind === "summary" || !sameVideo(held, active))) {
      update({ error: "video-changed" });
      return false;
    }
    const hasDocument = kind === "question" && files.list().some((file) => file.markdownId);
    const to = held || hasDocument ? recording.recordingRecipient()?.recipient : undefined;
    const tab = attached ? active : null;
    if (kind === "summary" && refs.some((ref) => ref.tabId !== active?.tabId)) return false;
    return withSend(async () => {
      // Agent requests access only if a tool actually needs to read the page.
      if (attached && chosen === "qa" && !(await page.grant())) return false;
      await ready;
      if (mine.signal.aborted) return false;
      const models = deps.models();
      if (models.status === "unreadable" || !resolveTarget(models.settings, models.choice)) {
        update({ error: models.status === "unreadable" ? "settings-unreadable" : "no-provider" });
        return false;
      }
      if (windowId === undefined || (attached && !tab?.url)) {
        update({ error: "not-sent" });
        return false;
      }
      const parts: ChatPart[] = [{ type: "text", text }];
      if (tab?.url)
        parts.push({
          type: "data-page",
          data: { tabId: tab.tabId, url: tab.url, title: tab.title ?? "" },
        });
      if (refs.length && kind !== "summary") {
        const refreshed = await referenceTabs(windowId, refs);
        if (mine.signal.aborted) return false;
        const removed = refreshed.length < refs.length;
        setRefs(refreshed);
        if (removed) {
          update({ error: "tabs-closed" });
          if (!tab && !refreshed.some((ref) => ref.tabId !== active?.tabId)) return false;
        }
        for (const { tabId, title, url, access } of refreshed) {
          if (tabId === active?.tabId) continue;
          if (access === "unsupported") {
            update({ error: "tabs-unavailable" });
            return false;
          }
          parts.push({ type: "data-page", data: { tabId, title, url } });
        }
      }
      const added = kind === "summary" ? [] : excerpts;
      for (const data of added) parts.push({ type: "data-excerpt", data });
      const sent = kind === "summary" ? [] : files.list();
      for (const { url: _, blob: __, tokens: ___, ...data } of sent)
        parts.push({ type: "data-file", data });
      if (draft && "id" in draft) parts.push({ type: "data-recording", data: { id: draft.id } });
      const message: ChatMessage = {
        id: crypto.randomUUID(),
        role: "user",
        parts,
        metadata: { mode: chosen, windowId, kind, createdAt: Date.now() },
      };
      const destination = id ?? crypto.randomUUID();
      const ids = sent.map((file) => file.id);
      if (ids.length) await deps.store.addFiles(destination, sent);
      const proof = draft && "network" in draft ? await panelProof().catch(() => null) : undefined;
      if (proof === null && !mine.signal.aborted) update({ error: "not-sent" });
      // A model change, a lost offer or a different chat while preparing the send cancels it.
      if (proof === null || mine.signal.aborted || !recording.valid(draft, chosen, attached)) {
        if (ids.length) await deps.store.removeFiles(ids).catch(() => undefined);
        return false;
      }
      if (
        held &&
        (!to ||
          held !== video.current() ||
          !sameVideo(held, deps.page.current()) ||
          to !== recording.recordingRecipient()?.recipient)
      ) {
        update({ error: "video-changed" });
        if (ids.length) await deps.store.removeFiles(ids).catch(() => undefined);
        return false;
      }
      if (hasDocument && (!to || to !== recording.recordingRecipient()?.recipient)) {
        update({ error: "markdown-recipient" });
        await deps.store.removeFiles(ids).catch(() => undefined);
        return false;
      }
      let reply = await command({
        type: "send",
        ...(hasDocument && { markdownRecipient: to }),
        ...(held && to && { video: { ref: held.ref, recipient: to } }),
        id: destination,
        message,
        ...(draft && "id" in draft && { share: draft.share }),
        ...(draft && "capture" in draft && { capture: draft.capture }),
        ...(draft && "network" in draft && { network: draft.network }),
        ...(proof && { networkProof: proof }),
      });
      // The worker can commit the turn and disappear before the receipt arrives. Never replay a token.
      if (
        !reply.ok &&
        reply.reason === "failed" &&
        draft &&
        "network" in draft &&
        !mine.signal.aborted
      ) {
        const saved = await deps.store.get(destination, 2).catch(() => undefined);
        if (saved?.messages.at(-2)?.id === message.id) reply = { ok: true };
      }
      // After "failed" the message may have been saved, and would need them.
      if (ids.length && !reply.ok && reply.reason !== "failed")
        await deps.store.removeFiles(ids).catch(() => undefined);
      if (mine.signal.aborted) return false;
      if (!accepted(reply, destination)) {
        if (draft && draft === recording.current()) recording.invalidate();
        return false;
      }
      if (draft === recording.current()) {
        recording.clear();
        setIncludePage(true);
      }
      if (held && held === video.current()) video.attach();
      // Keep what was added while the command was on its way.
      setExcerpts(excerpts.filter((excerpt) => !added.includes(excerpt)));
      if (ids.length) files.remove(ids);
      await reload();
      return !mine.signal.aborted;
    });
  }

  async function act(request: Command) {
    const mine = selection;
    update({ error: null });
    const reply = await command(request);
    if (mine.signal.aborted) return;
    if (!reply.ok) {
      update({ error: reply.reason === "failed" ? "not-sent" : reply.reason });
      return;
    }
    await reload();
  }

  function pending(answerId: string, approvalId: string) {
    const last = messages.at(-1);
    if (
      last?.id !== answerId ||
      !("turn" in last.metadata) ||
      last.metadata.turn.status !== "waiting"
    )
      return;
    const call = last.parts.find(
      (part) =>
        "state" in part && part.state === "approval-requested" && part.approval.id === approvalId,
    );
    if (!call || !("toolCallId" in call)) return;
    const part = last.parts.find(
      (part) => part.type === "data-approval" && part.data.toolCallId === call.toolCallId,
    );
    return part?.type === "data-approval" ? part.data : undefined;
  }

  /** self: not approved, because the reader has done it on the page. */
  async function decide(
    answerId: string,
    approvalId: string,
    approved: boolean,
    self = false,
    request?: CaptureRequest,
  ) {
    const page = pending(answerId, approvalId);
    if (!id || !page) return;
    if (approved && page.reason === "recording") {
      if (
        !request ||
        request.recipient !== recording.recordingRecipient()?.recipient ||
        (page.upgrade && request.reload)
      )
        return;
      return act({ type: "decide", id, answerId, approvalId, approved, capture: request });
    }
    const { signal } = selection;
    if (approved && (page.reason === "grant" || page.reason === "load")) {
      const user = messages.at(-2)?.metadata;
      if (!user || !("windowId" in user)) return;
      const allowed = await allowPage(page, user.windowId, signal).catch(() => false);
      if (!allowed || signal.aborted || !pending(answerId, approvalId)) return;
    }
    await act({ type: "decide", id, answerId, approvalId, approved, ...(self && { self }) });
  }

  async function refreshHistory() {
    if (!historyOpen) return;
    const mine = ++historyRead;
    try {
      const history = await deps.store.list();
      if (mine === historyRead) update({ history });
    } catch {
      if (mine === historyRead) update({ error: "history-error" });
    }
  }

  async function refreshRecordings() {
    const mine = ++recordingsRead;
    const reply = await command({ type: "running" });
    if (mine === recordingsRead && !disposed && reply.ok)
      update({ recordings: reply.recordings ?? [] });
  }

  async function stopRecording({
    id: owner,
    answerId,
    runId,
  }: Pick<ActiveRecording, "id" | "answerId" | "runId">) {
    const mine = selection;
    const reply = await command({ type: "stop", id: owner, answerId, runId });
    if (mine.signal.aborted) return false;
    if (!reply.ok) {
      update({ error: "not-sent" });
      return false;
    }
    void refreshRecordings();
    if (id === owner) await reload();
    return !mine.signal.aborted;
  }

  function changed(value: unknown) {
    const parsed = changeSchema.safeParse(value);
    if (!parsed.success) return;
    const notice = parsed.data;
    if ("recordings" in notice) {
      setState((s) => {
        s.recordingsVersion = (s.recordingsVersion ?? 0) + 1;
      });
      const draft = recording.current();
      if (draft && "id" in draft) {
        void deps.store.recordingRow(draft.id).then(
          (row) => {
            if (!row && recording.current() === draft) recording.clear();
          },
          () => {
            if (recording.current() === draft) update({ error: "history-error" });
          },
        );
      }
      return void refreshRecordings();
    }
    if ("cleared" in notice || ("deleted" in notice && notice.deleted === parked?.id))
      discardParked();
    if ("cleared" in notice || ("deleted" in notice && notice.deleted === id)) {
      void selectConversation(null);
    } else if ("id" in notice && notice.id === id && !detach) {
      void reload();
    }
    void refreshHistory();
  }

  onSettled(() => {
    const channel = new BroadcastChannel("sidesloth-chats");
    channel.onmessage = (event) => changed(event.data);
    ready = restore();
    void refreshRecordings();
    void openInbox().catch(() => undefined);
    const read = ++modeRead;
    void browser.storage.local
      .get(MODE)
      .then((stored) => {
        const parsed = modeSchema.safeParse(stored[MODE]);
        if (!disposed && read === modeRead && parsed.success) showMode(parsed.data);
      })
      .catch(() => undefined);
    const onStorage = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === "session")
        void ready.then(() => {
          if (windowId === undefined || disposed) return;
          receive(changes[inboxKey(windowId)]?.newValue);
          void video.receive(
            changes[videoInboxKey(windowId)]?.newValue,
            windowId,
            selection.signal,
          );
        });
      if (area !== "local") return;
      if (MODE in changes) {
        modeRead++;
        const parsed = modeSchema.safeParse(changes[MODE]?.newValue);
        if (parsed.success) showMode(parsed.data);
      }
    };
    browser.storage.onChanged.addListener(onStorage);
    return () => {
      recording.clear();
      disposed = true;
      parked?.files.discard();
      capture.stop();
      files.clear();
      selection.abort();
      readNumber++;
      historyRead++;
      historyOpen = false;
      disconnect();
      channel.close();
      browser.storage.onChanged.removeListener(onStorage);
    };
  });

  return {
    state,
    ...page,
    models: deps.models,
    recordingStore: deps.store,
    takeVideo,
    returnToDraft,
    dismissVideo: video.dismiss,
    removeVideo() {
      if (!sending) video.attach();
    },
    recordingRecipient: recording.recordingRecipient,
    attachRecording: recording.attachRecording,
    shareRecording: recording.shareRecording,
    shareNetwork: recording.shareNetwork,
    configureRecording: recording.configureRecording,
    removeRecording: recording.clear,
    expireRecording: recording.invalidate,
    get draftSignal() {
      return selection.signal;
    },
    stopRecording,
    async connectModel(edited: AbortSignal) {
      const signal = AbortSignal.any([selection.signal, edited]);
      const target = deps.page.current();
      const attached = includePage;
      // The active tab follows Settings. A duplicate explicit reference must not follow a navigation either.
      setIncludePage(false);
      const before = refs;
      if (target && refs.some((ref) => ref.tabId === target.tabId)) removeRef(target.tabId);
      const remaining = refs;
      update({ error: null });
      const result = await openSetup(target, signal);
      if (signal.aborted || remaining !== refs || sending || recording.current()) return false;
      if (result === "changed") {
        if (attached || before !== remaining) update({ error: "connect-page-changed" });
        return false;
      }
      if (before !== remaining) setRefs(before);
      if (attached) setIncludePage(true);
      return true;
    },
    /** Takes effect at once, for every window: the choice is global. */
    async selectModel(ref: ModelRef) {
      update({ error: null });
      if (!(await updateChoice((choice) => ({ ...choice, selected: ref }))) && !disposed)
        update({ error: "settings-unreadable" });
    },
    async setEffort(ref: ModelRef, effort: Effort | null) {
      const key = effortKey(ref.provider, ref.model);
      const saved = await updateChoice((choice) => {
        const { [key]: _, ...rest } = choice.effort;
        return { ...choice, effort: effort ? { ...rest, [key]: effort } : rest };
      });
      if (!saved && !disposed) update({ error: "settings-unreadable" });
    },
    setIncludePage,
    listRefs,
    toggleRef,
    removeRef,
    activateRef,
    grantRef,
    addSelection() {
      const source = selected();
      if (source) addExcerpt(source);
    },
    removeExcerpt(n: number) {
      if (!sending) setExcerpts(excerpts.filter((excerpt) => excerpt.n !== n));
    },
    addFiles(picked: readonly File[]) {
      const load = () => import("./prepare-file");
      return files.add(
        picked.map((file) => ({
          name: file.name,
          prepare: async (room) => (await load()).prepareFile(file, room),
        })),
      );
    },
    removeFiles(ids: readonly string[]) {
      if (sending) return;
      files.remove(ids);
      if (restorePage && !files.list().some((item) => item.markdownId)) {
        restorePage = false;
        setIncludePage(true);
      }
    },
    loadMarkdown,
    attachMarkdown,
    extractMarkdown: () => sendMarkdown({ kind: "extract" }),
    processMarkdown(
      file: MarkdownDocument,
      kind: "supplement" | "digest",
      recipient: string,
      sections?: string[],
    ) {
      return sendMarkdown({ kind, file, recipient, ...(sections && { sections }) });
    },
    capture: capture.start,
    captureAll: capture.whole,
    cancelCapture: capture.stop,
    file: deps.store.file,
    setMode(next: Mode) {
      if (next === "agent" && support === false) return;
      modeRead++;
      showMode(next);
      void browser.storage.local.set({ [MODE]: next }).catch(() => undefined);
    },
    ask: (question: string, mode?: Mode) => send(question, "question", mode),
    summarize: () => send(msg("summarize_page"), "summary"),
    newConversation: () => selectConversation(null),
    selectConversation,
    loadEarlier() {
      limit += PAGE_SIZE;
      return reload();
    },
    tabTitle(messageId: string, tabId: number) {
      const message = messages.find((m) => m.id === messageId);
      const tabs = message?.parts.find((p) => p.type === "data-tabs");
      return tabs?.data.find((tab) => tab.tabId === tabId)?.title;
    },
    toolOutput(messageId: string, toolCallId: string): unknown {
      const part = toolPart(messageId, toolCallId);
      return part && "output" in part ? part.output : undefined;
    },
    toolFailed(messageId: string, toolCallId: string) {
      const part = toolPart(messageId, toolCallId);
      return part ? toolFailed(part) : false;
    },
    decide,
    async resume(answerId: string) {
      if (id && windowId !== undefined && messages.at(-1)?.id === answerId)
        await act({ type: "resume", id, answerId, windowId });
    },
    async stop() {
      const last = messages.at(-1);
      if (id && last && "runId" in last.metadata) {
        await act({ type: "stop", id, answerId: last.id, runId: last.metadata.runId });
      }
    },
    async openHistory() {
      update({ error: null });
      const mine = ++historyRead;
      // Wake a restarted worker so its interruption sweep commits before the index read.
      const reply = await command({ type: "running" });
      if (mine !== historyRead) return;
      if (!reply.ok) return update({ error: "history-error" });
      historyOpen = true;
      await refreshHistory();
    },
    closeHistory() {
      historyOpen = false;
      historyRead++;
      if (!disposed) update({ history: [] });
    },
    async deleteConversation(deleted: string) {
      const result = await command({ type: "delete", id: deleted });
      if (disposed) return;
      if (!result.ok) return update({ error: "history-error" });
      if (parked?.id === deleted) discardParked();
      if (id === deleted) await selectConversation(null);
      await refreshHistory();
    },
    async clearAll() {
      const mine = selection;
      const result = await command({ type: "clear" });
      if (!result.ok) throw new Error("Clear failed");
      discardParked();
      if (!mine.signal.aborted) await selectConversation(null);
      await refreshHistory();
    },
  };
}

export type Chat = ReturnType<typeof createChat>;
