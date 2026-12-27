import "fake-indexeddb/auto";
import type { ChatMessage, ChatPart, Source, TurnState } from "@sidesloth/core";
import { estimateTokens } from "@sidesloth/core/budget";
import { CHOICE_KEY } from "@sidesloth/llm";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { saveDocument } from "../markdown/document";
import { type Conversation, createChatStore } from "../platform/chat-store";
import * as options from "../platform/open-options";
import * as protocol from "../platform/protocol";
import type { ModelsRead } from "../platform/settings";
import { createFakePageAccess, fakeDoc } from "../testing/fake-page-access";
import { modelsRead, PROVIDER_ID, testModel, testProvider } from "../testing/models";
import * as video from "../video/handoff";
import { createChat } from "./chat";
import type { Frames } from "./stream-text";

const A = { tabId: 1, url: "https://a.test/page", title: "A" };
const B = { tabId: 2, url: "https://b.test/page", title: "B" };
const selectionKey = () => `panel:conversation:${windowId}`;
const user: ChatMessage = {
  id: "question",
  role: "user",
  metadata: { windowId: 1, mode: "qa", createdAt: 1 },
  parts: [{ type: "text", text: "First?" }],
};
function answer(turn: TurnState = { status: "done" }, text = "First."): ChatMessage {
  return {
    id: "answer",
    role: "assistant",
    parts: [{ type: "text", text }],
    metadata: { mode: "qa", createdAt: 1, updatedAt: 1, runId: "run", turn, model: "m", calls: [] },
  };
}
function conversation(id: string, status: Conversation["status"] = ""): Conversation {
  return {
    id,
    status,
    title: `Title: ${id}`,
    host: "",
    version: 2,
    createdAt: 1,
    updatedAt: 1,
    messages: [user, answer({ status: status || "done" }, status ? "" : "First.")],
  };
}

function manualFrames() {
  const queue = new Map<number, () => void>();
  let next = 1;
  const frames: Frames = {
    request: (callback) => {
      queue.set(next, callback);
      return next++;
    },
    cancel: (handle) => queue.delete(handle),
  };
  return {
    frames,
    paint() {
      const callbacks = [...queue.values()];
      queue.clear();
      for (const callback of callbacks) callback();
      flush();
    },
    pending: () => queue.size,
  };
}

// Keep delivering after disconnect so a test can simulate queued events from an old port.
function fakePort() {
  let listener: (event: unknown) => void = () => undefined;
  let drop: () => void = () => undefined;
  return {
    onMessage: {
      addListener(fn: typeof listener) {
        listener = fn;
      },
    },
    onDisconnect: {
      addListener(fn: typeof drop) {
        drop = fn;
      },
    },
    disconnect: vi.fn(),
    postMessage: vi.fn(),
    emit: (event: protocol.ChatEvent) => listener(event),
    snapshot(text: string, seq = 1) {
      listener({
        type: "snapshot",
        seq,
        answer: answer({ status: "running" }, text),
        progress: null,
      });
    },
    patch(seq: number, text: string, runId = "run") {
      listener({ type: "patch", seq, runId, changes: [{ type: "text", index: 0, text }] });
    },
    drop: () => drop(),
  };
}

const ports: ReturnType<typeof fakePort>[] = [];
const disposers: (() => void)[] = [];
const handle = vi.fn<(command: protocol.Command) => Promise<protocol.Reply>>();
let windowId: number;
let store: ReturnType<typeof createChatStore>;
let channel: BroadcastChannel;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  windowId = (await fakeBrowser.windows.create({ focused: true }))?.id ?? 0;
  store = createChatStore(crypto.randomUUID());
  channel = new BroadcastChannel("sidesloth-chats");
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key) => key);
  vi.spyOn(fakeBrowser.runtime, "connect").mockImplementation(() => {
    const port = fakePort();
    ports.push(port);
    return port as unknown as ReturnType<typeof fakeBrowser.runtime.connect>;
  });
  handle.mockReset().mockImplementation(async (cmd) => {
    if (cmd.type === "send")
      await store.put({ ...conversation(cmd.id), messages: [cmd.message, answer()] });
    if (cmd.type === "delete") await store.delete(cmd.id);
    if (cmd.type === "clear") await store.clear();
    return { ok: true };
  });
  vi.spyOn(protocol, "sendMessage").mockImplementation(async (_key, cmd) => {
    if (typeof cmd === "number") throw new Error("unexpected target notice");
    return handle(cmd);
  });
});

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  channel.close();
  ports.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

async function setup(initial: ModelsRead = modelsRead()) {
  const page = createFakePageAccess();
  page.add({ tab: A, access: "granted", doc: fakeDoc(A.url), documentId: "doc-a" });
  page.add({ tab: B, access: "granted", doc: fakeDoc(B.url), documentId: "doc-b" });
  page.switchTo(A.tabId);
  const paint = manualFrames();
  let setModels: (read: ModelsRead) => void = () => undefined;
  const chat = createRoot((dispose) => {
    disposers.push(dispose);
    const [models, set] = createSignal(initial);
    setModels = (read) => set(() => read);
    return createChat({ page: page.adapter, store, models, frames: paint.frames });
  });
  await tick();
  // Opening now asks once about recordings. Other assertions concern commands after mounting.
  expect(handle.mock.calls.at(-1)?.[0]).toEqual({ type: "running" });
  handle.mockClear();
  return { page, paint, chat, setModels };
}

async function streaming() {
  await store.put(conversation("a", "running"));
  const panel = await setup();
  await panel.chat.selectConversation("a");
  const port = ports[0];
  if (!port) throw new Error("not subscribed");
  return { ...panel, port };
}

const other = { ...B, loaded: true, access: "granted" as const };

test.each(["returned", "changed", "new chat", "edited", "detached"])(
  "first connection only restores the same draft's original page: %s",
  async (result) => {
    const { chat, page } = await setup(modelsRead([]));
    const pending = Promise.withResolvers<"returned" | "changed">();
    const open = vi.spyOn(options, "openSetup").mockReturnValue(pending.promise);
    await chat.toggleRef(other);
    page.switchTo(B.tabId);
    if (result === "detached") chat.setIncludePage(false);
    const edit = new AbortController();
    const connecting = chat.connectModel(edit.signal);
    flush();
    expect(open).toHaveBeenCalledWith(B, expect.any(AbortSignal));
    expect(chat.state.includePage).toBe(false);
    if (result === "new chat") {
      await chat.newConversation();
      chat.setIncludePage(false);
    }
    if (result === "edited") edit.abort();
    pending.resolve(result === "changed" ? "changed" : "returned");
    await connecting;
    flush();
    expect(chat.state.includePage).toBe(result === "returned");
    expect(chat.state.error).toBe(result === "changed" ? "connect-page-changed" : null);
    if (result === "changed") expect(chat.state.refs).toEqual([]);
    expect(handle).not.toHaveBeenCalled();
  },
);

const activeRecording = {
  id: "another",
  answerId: "answer",
  runId: "run",
  origin: "https://a.test",
  tabId: 1,
  fields: ["body" as const],
  paused: true,
};

test("reopening discovers paused recordings in other chats and a broadcast refreshes them", async () => {
  handle.mockResolvedValueOnce({ ok: true, recordings: [activeRecording] });
  const { chat } = await setup();
  flush();
  expect(chat.state.recordings).toEqual([activeRecording]);
  await chat.stopRecording(activeRecording);
  expect(handle).toHaveBeenCalledWith({
    type: "stop",
    id: "another",
    answerId: "answer",
    runId: "run",
  });
  handle.mockResolvedValueOnce({ ok: true, recordings: [{ ...activeRecording, paused: false }] });
  channel.postMessage({ recordings: true });
  await vi.waitFor(() => expect(chat.state.recordings?.[0]?.paused).toBe(false));
});

test("deleting a recording retires its draft but a late lookup cannot clear a new one", async () => {
  const { chat } = await setup();
  const pending = Promise.withResolvers<undefined>();
  const lookup = vi.spyOn(store, "recordingRow").mockReturnValueOnce(pending.promise);
  chat.attachRecording("first");
  channel.postMessage({ recordings: true });
  await vi.waitFor(() => expect(lookup).toHaveBeenCalledWith("first"));
  chat.attachRecording("second");
  pending.resolve(undefined);
  await tick();
  flush();
  expect(chat.state.recording).toEqual({ id: "second" });
  channel.postMessage({ recordings: true });
  await vi.waitFor(() => {
    flush();
    expect(chat.state.recording).toBeUndefined();
  });
});

async function sourceTab() {
  const tab = await fakeBrowser.tabs.create({ url: A.url, windowId, active: true });
  const source = { ...tab, id: A.tabId, active: true, windowId };
  const get = vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(async () => source);
  return { source, get };
}

function article(id: string, text = "Original text") {
  const header = `# A\n\n${A.url}`;
  const blob = saveDocument({
    ref: { id, name: "A.md", kind: "extract", chars: text.length, sections: 1, partial: "folded" },
    page: A,
    documentId: "doc-a",
    snapshotId: "snap-a",
    sections: [{ id: "c1", text, title: "A", anchor: { start: "Original", end: "text" } }],
    header,
  });
  return { id, blob };
}

async function withArticle(...docs: ReturnType<typeof article>[]) {
  const panel = await setup();
  await store.put(conversation("a"));
  await panel.chat.selectConversation("a");
  const lookup = vi
    .spyOn(store, "file")
    .mockImplementation(async (id) => docs.find((doc) => doc.id === id)?.blob);
  async function load(id: string) {
    const doc = await panel.chat.loadMarkdown(id);
    if (!doc) throw Error("Missing article");
    return doc;
  }
  return { ...panel, lookup, load, recipient: panel.chat.recordingRecipient()?.recipient ?? "" };
}

test("Markdown extraction needs no model and sends the clicked page but none of the Agent draft", async () => {
  const { chat, page } = await setup(modelsRead([]));
  await sourceTab();
  chat.setMode("agent");
  chat.attachRecording("saved");
  await chat.toggleRef(other);
  page.selection()?.({ documentId: "doc-a", text: "Selection" });
  chat.addSelection();
  await chat.addFiles([new File(["Private"], "draft.txt")]);
  expect(await chat.extractMarkdown()).toBe(true);
  flush();
  expect(handle).toHaveBeenCalledExactlyOnceWith({
    type: "send",
    id: chat.state.conversationId,
    message: {
      id: expect.any(String),
      role: "user",
      parts: [
        { type: "text", text: "md_extract" },
        { type: "data-page", data: A },
      ],
      metadata: { mode: "qa", kind: "extract", windowId, createdAt: expect.any(Number) },
    },
  });
  expect(chat.state).toMatchObject({
    mode: "agent",
    includePage: false,
    refs: [other],
    recording: { id: "saved" },
    files: [{ name: "draft.txt" }],
    excerpts: [{ text: "Selection" }],
  });
});

test("Markdown extraction requests permission in the click and rejects stale, moved or revoked targets", async () => {
  const { chat, page } = await setup();
  const { source, get } = await sourceTab();
  page.revoke("https://a.test");
  page.answerRequests("denied");
  const denied = chat.extractMarkdown();
  expect(page.calls.requestAccess).toEqual([A]);
  expect(await denied).toBe(false);
  page.answerRequests("granted");
  const changed = chat.extractMarkdown();
  page.switchTo(B.tabId);
  expect(await changed).toBe(false);
  page.switchTo(A.tabId);
  await tick();
  get.mockImplementationOnce(async () => ({ ...source, windowId: windowId + 1 }));
  expect(await chat.extractMarkdown()).toBe(false);
  const held = Promise.withResolvers<typeof source>();
  get.mockClear().mockImplementationOnce(() => held.promise);
  const pending = chat.extractMarkdown();
  expect(await chat.extractMarkdown()).toBe(false);
  expect(await chat.ask("blocked")).toBe(false);
  await vi.waitFor(() => expect(get).toHaveBeenCalled());
  page.revoke("https://a.test");
  held.resolve(source);
  expect(await pending).toBe(false);
  const stale = chat.extractMarkdown();
  await chat.newConversation();
  expect(await stale).toBe(false);
  expect(handle).not.toHaveBeenCalled();
});

test("Markdown processing pins the recipient and supplement source, but digest only needs the saved version", async () => {
  const { chat, page, load, recipient, setModels } = await withArticle(article("v1"));
  const file = await load("v1");
  await sourceTab();
  chat.setMode("agent");
  await chat.addFiles([new File(["Private"], "draft.txt")]);
  expect(await chat.processMarkdown(file, "supplement", "wrong")).toBe(false);
  const stale = chat.processMarkdown(file, "supplement", recipient);
  setModels(modelsRead([]));
  flush();
  expect(await stale).toBe(false);
  setModels(modelsRead());
  flush();
  expect(await chat.processMarkdown(file, "supplement", recipient)).toBe(true);
  page.switchTo(B.tabId);
  expect(await chat.processMarkdown(file, "supplement", recipient)).toBe(false);
  expect(await chat.processMarkdown(file, "digest", recipient, [])).toBe(false);
  const ids = ["c1"];
  const digest = chat.processMarkdown(file, "digest", recipient, ids);
  ids.push("changed");
  expect(await digest).toBe(true);
  expect(handle).toHaveBeenCalledTimes(2);
  for (const [index, kind] of ["supplement", "digest"].entries()) {
    expect(handle.mock.calls[index]?.[0]).toEqual({
      type: "send",
      id: "a",
      message: {
        id: expect.any(String),
        role: "user",
        parts: [{ type: "text", text: `md_reader_ask_${kind}` }],
        metadata: {
          mode: "qa",
          kind,
          windowId,
          createdAt: expect.any(Number),
          markdown: { id: "v1", recipient, ...(index && { sections: ["c1"] }) },
        },
      },
    });
  }
  flush();
  expect(chat.state).toMatchObject({ mode: "agent", files: [{ name: "draft.txt" }] });
});

test("Markdown lookups stay scoped to the selected conversation and late results are discarded", async () => {
  const { chat, lookup, load, recipient } = await withArticle(article("v1"));
  const file = await load("v1");
  expect(lookup).toHaveBeenCalledWith("v1", { conversationId: "a", kind: "markdown" });
  expect(await chat.loadMarkdown("missing")).toBeNull();
  lookup.mockRejectedValueOnce(Error("disk failed"));
  expect(await chat.loadMarkdown("v1")).toBeNull();
  const pending = chat.loadMarkdown("v1");
  const preparing = chat.attachMarkdown(file);
  await chat.newConversation();
  expect(await pending).toBeNull();
  expect(await preparing).toBe(false);
  expect(await chat.attachMarkdown(file)).toBe(false);
  expect(await chat.processMarkdown(file, "digest", recipient, ["c1"])).toBe(false);
  flush();
  expect(chat.state).toMatchObject({ files: [], includePage: true, error: null });
  expect(handle).not.toHaveBeenCalled();
});

test("Markdown copies are unique by version and removing the last restores only an untouched page choice", async () => {
  const { chat, load } = await withArticle(article("v1"), article("v2"));
  const a = await load("v1");
  const b = await load("v2");
  await Promise.all([chat.attachMarkdown(a), chat.attachMarkdown(a), chat.attachMarkdown(b)]);
  flush();
  expect(chat.state.files.map((file) => file.markdownId)).toEqual(["v1", "v2"]);
  expect(chat.state.includePage).toBe(false);
  for (const expected of [false, true]) {
    chat.removeFiles([chat.state.files[0]?.id ?? ""]);
    flush();
    expect(chat.state.includePage).toBe(expected);
  }
  expect(await chat.attachMarkdown(a)).toBe(true);
  flush();
  chat.setIncludePage(true);
  chat.setIncludePage(false);
  chat.removeFiles([chat.state.files[0]?.id ?? ""]);
  flush();
  expect(chat.state.includePage).toBe(false);
  expect(handle).not.toHaveBeenCalled();
});

test("a rejected Markdown copy or a newer page choice during preparation keeps the page attached", async () => {
  const { chat, load } = await withArticle(article("v1"));
  const file = await load("v1");
  await chat.addFiles(Array.from({ length: 5 }, (_, i) => new File(["data"], `${i}.txt`)));
  expect(await chat.attachMarkdown(file)).toBe(false);
  flush();
  expect(chat.state.includePage).toBe(true);
  expect(chat.state.fileNotes).toEqual([{ name: "A.md", problem: "count" }]);
  chat.removeFiles([chat.state.files[0]?.id ?? ""]);
  chat.setIncludePage(false);
  const pending = chat.attachMarkdown(file);
  chat.setIncludePage(true);
  expect(await pending).toBe(true);
  flush();
  expect(chat.state.includePage).toBe(true);
});

test("changing the model endpoint while a Markdown copy is stored leaves it in the draft", async () => {
  const { chat, load, setModels } = await withArticle(article("v1"));
  await chat.attachMarkdown(await load("v1"));
  const saved = Promise.withResolvers<void>();
  const writing = Promise.withResolvers<void>();
  vi.spyOn(store, "addFiles").mockImplementationOnce(async () => {
    writing.resolve();
    await saved.promise;
  });
  const remove = vi.spyOn(store, "removeFiles");
  const sent = chat.ask("Use this version");
  await writing.promise;
  setModels(modelsRead([testProvider({ endpoints: { chat: "https://another.test" } })]));
  flush();
  saved.resolve();
  expect(await sent).toBe(false);
  expect(handle).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledWith([chat.state.files[0]?.id]);
  expect(chat.state.files[0]?.markdownId).toBe("v1");
});

test("Markdown uses the remaining text budget; only an explicit send stores its own truncated copy", async () => {
  const { chat, load } = await withArticle(article("v1", "a".repeat(192_000)), article("v2"));
  const original = await load("v1");
  const add = vi.spyOn(store, "addFiles");
  await chat.addFiles([new File(["a".repeat(48_000)], "draft.txt")]);
  expect(await chat.attachMarkdown(original)).toBe(true);
  expect(await chat.attachMarkdown(await load("v2"))).toBe(false);
  flush();
  expect(chat.state.fileNotes).toEqual([{ name: "A.md", problem: "text-full" }]);
  const copy = chat.state.files[1];
  expect(copy).toMatchObject({
    name: "A.md",
    markdownId: "v1",
    kind: "text",
    kept: expect.any(Number),
  });
  expect(copy?.id).not.toBe("v1");
  expect(add).not.toHaveBeenCalled();
  expect(handle).not.toHaveBeenCalled();
  expect(await chat.ask("Explain")).toBe(true);
  const kept = (await add.mock.lastCall?.[1][1]?.blob.text()) ?? "";
  expect(estimateTokens(kept)).toBe(12_000);
  expect(original.markdown.startsWith(kept)).toBe(true);
  expect(handle.mock.lastCall?.[0]).toMatchObject({
    message: {
      parts: [
        { type: "text", text: "Explain" },
        { type: "data-file", data: { name: "draft.txt" } },
        { type: "data-file", data: { id: copy?.id, markdownId: "v1" } },
      ],
    },
  });
});

test("a Network batch stays in the draft and sends only its one-use token without the default page", async () => {
  const { chat } = await setup();
  const release = vi.fn();
  const recipient = chat.recordingRecipient()?.recipient ?? "";
  expect(chat.shareNetwork("once", recipient, [3], "R4 PRIVATE_VIEW", release)).toBe(true);
  chat.attachRecording("automatic-after-stop");
  flush();
  expect(chat.state.recording).toMatchObject({ network: true, preview: "R4 PRIVATE_VIEW" });
  expect(JSON.stringify(chat.state.recording)).not.toContain("once");
  expect(await chat.ask("Compare")).toBe(true);
  const sent = handle.mock.calls.at(-1)?.[0];
  expect(sent).toMatchObject({
    network: "once",
    message: { parts: [{ type: "text", text: "Compare" }] },
  });
  expect(JSON.stringify(sent)).not.toContain("PRIVATE_VIEW");
  expect(release).toHaveBeenCalledOnce();
  expect(await chat.ask("Follow-up")).toBe(true);
  expect(handle.mock.calls.at(-1)?.[0]).not.toHaveProperty("network");
});

test("a lost Network receipt recognizes the saved turn without retrying the model call", async () => {
  const { chat } = await setup();
  const release = vi.fn();
  const to = chat.recordingRecipient()?.recipient ?? "";
  expect(chat.shareNetwork("once", to, [2], "R3 {}", release)).toBe(true);
  handle.mockImplementationOnce(async (cmd) => {
    if (cmd.type === "send")
      await store.put({ ...conversation(cmd.id), messages: [cmd.message, answer()] });
    throw Error("lost receipt");
  });
  expect(await chat.ask("Already saved")).toBe(true);
  flush();
  expect(chat.state.recording).toBeUndefined();
  expect(chat.state.messages).toHaveLength(2);
  expect(handle).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});

test("expired Network data cannot reappear after changing model or a late disconnect", async () => {
  const { chat, setModels } = await setup();
  const recipient = chat.recordingRecipient()?.recipient ?? "";
  const release = vi.fn();
  expect(chat.shareNetwork("one", recipient, [0], "R1 old", release)).toBe(true);
  expect(chat.shareNetwork("two", recipient, [1], "R2 new", release)).toBe(true);
  chat.expireRecording("one");
  flush();
  expect(chat.state.recording).toMatchObject({ preview: "R2 new" });
  setModels(modelsRead([testProvider({ endpoints: { chat: "https://another.test" } })]));
  flush();
  setModels(modelsRead());
  flush();
  expect(chat.state.recording).toEqual({ network: true });
  expect(release).toHaveBeenCalledTimes(2);
  expect(await chat.ask("Compare")).toBe(false);
  expect(handle).not.toHaveBeenCalled();
  await chat.newConversation();
  flush();
  expect(chat.state.recording).toBeUndefined();
});

test("a local recording requires preview and shares only its reference once without a page", async () => {
  const { chat } = await setup();
  chat.attachRecording("saved");
  expect(await chat.ask("Review")).toBe(false);
  const share = {
    id: "saved",
    indices: [3],
    recipient: chat.recordingRecipient()?.recipient ?? "",
  };
  const preview = 'R4 {"path":"/private-preview"}';
  expect(chat.shareRecording(share, preview)).toBe(true);
  flush();
  expect(chat.state.recording).toMatchObject({ preview });
  expect(await chat.ask("Review")).toBe(true);
  expect(JSON.stringify(handle.mock.calls.at(-1)?.[0])).not.toContain("private-preview");
  flush();
  expect(chat.state.recording).toBeUndefined();
  expect(handle.mock.calls.at(-1)?.[0]).toMatchObject({
    share,
    message: {
      parts: [
        { type: "text", text: "Review" },
        { type: "data-recording", data: { id: "saved" } },
      ],
    },
  });
  expect(await chat.ask("Again")).toBe(true);
  const next = handle.mock.calls.at(-1)?.[0];
  expect(next).not.toHaveProperty("share");
  expect(next?.type === "send" && next.message.parts.some((p) => p.type === "data-recording")).toBe(
    false,
  );
});

test("switching provider endpoints invalidates the selection even after switching back", async () => {
  const { chat, setModels } = await setup();
  const share = {
    id: "saved",
    indices: [0],
    recipient: chat.recordingRecipient()?.recipient ?? "",
  };
  expect(chat.shareRecording(share, "R1 {}")).toBe(true);
  setModels(modelsRead([testProvider({ endpoints: { chat: "https://another.test" } })]));
  flush();
  expect(chat.shareRecording(share, "R1 {}")).toBe(false);
  setModels(modelsRead());
  flush();
  expect(await chat.ask("Review")).toBe(false);
  await chat.newConversation();
  flush();
  expect(chat.state.recording).toBeUndefined();
});

test("preconfigured capture needs Agent and the inspected tab, and releases the offer on reset or send", async () => {
  const { chat, page } = await setup();
  const capture = {
    token: "offer",
    fields: ["body" as const],
    reload: true,
    recipient: chat.recordingRecipient()?.recipient ?? "",
  };
  const release = vi.fn();
  const configure = () => chat.configureRecording(capture, A.tabId, "https://a.test", release);
  expect(configure()).toBe(false);
  chat.setMode("agent");
  chat.setIncludePage(false);
  expect(configure()).toBe(true);
  expect(release).not.toHaveBeenCalled();
  page.switchTo(B.tabId);
  expect(await chat.ask("Go")).toBe(false);
  await chat.newConversation();
  expect(release).toHaveBeenCalledOnce();
  page.switchTo(A.tabId);
  expect(configure()).toBe(true);
  expect(await chat.ask("Go")).toBe(true);
  expect(handle.mock.calls.at(-1)?.[0]).toMatchObject({
    capture,
    message: {
      metadata: { mode: "agent" },
      parts: [{ type: "text" }, { type: "data-page", data: A }],
    },
  });
  expect(release).toHaveBeenCalledTimes(2);
});

test("an old port cannot invalidate a newer offer and losing the current one blocks send", async () => {
  const { chat } = await setup();
  chat.setMode("agent");
  const release = vi.fn();
  const capture = {
    token: "first",
    fields: [],
    reload: false,
    recipient: chat.recordingRecipient()?.recipient ?? "",
  };
  expect(chat.configureRecording(capture, 1, activeRecording.origin, release)).toBe(true);
  expect(
    chat.configureRecording({ ...capture, token: "second" }, 1, activeRecording.origin, release),
  ).toBe(true);
  chat.expireRecording("first");
  expect(release).toHaveBeenCalledOnce();
  chat.expireRecording("second");
  expect(release).toHaveBeenCalledTimes(2);
  expect(await chat.ask("Go")).toBe(false);
  expect(handle).not.toHaveBeenCalled();
});

test("recording approvals require a matching offer and recipient and upgrades cannot refresh", async () => {
  const request = answer({ status: "waiting" });
  request.parts = [
    {
      type: "tool-request_recording",
      toolCallId: "tool",
      state: "approval-requested",
      approval: { id: "approval" },
      input: {},
    },
    {
      type: "data-approval",
      data: { ...A, reason: "recording", upgrade: true, toolCallId: "tool" },
    },
  ];
  await store.put({ ...conversation("a", "waiting"), messages: [user, request] });
  const { chat } = await setup();
  await chat.selectConversation("a");
  const capture = {
    token: "offer",
    fields: ["body" as const],
    reload: false,
    recipient: chat.recordingRecipient()?.recipient ?? "",
  };
  await chat.decide("answer", "approval", true);
  await chat.decide("answer", "approval", true, false, { ...capture, reload: true });
  await chat.decide("answer", "approval", true, false, { ...capture, recipient: "another" });
  expect(handle).not.toHaveBeenCalled();
  await chat.decide("answer", "approval", true, false, capture);
  expect(handle).toHaveBeenCalledExactlyOnceWith({
    type: "decide",
    id: "a",
    answerId: "answer",
    approvalId: "approval",
    approved: true,
    capture,
  });
});

test("the picker checks each origin once without probing and a refused grant never adds a tab", async () => {
  const { chat } = await setup();
  const tab = await fakeBrowser.tabs.create({ url: B.url, windowId });
  vi.spyOn(fakeBrowser.tabs, "query").mockImplementation(async () => [
    { ...tab, id: 2 },
    { ...tab, id: 3, discarded: true },
    { ...tab, id: 4, url: "chrome://settings/" },
    { ...tab, id: 5, windowId: 999 },
  ]);
  const contains = vi
    .spyOn(fakeBrowser.permissions, "contains")
    .mockImplementation(async () => false);
  const inject = vi.spyOn(fakeBrowser.scripting, "executeScript");
  const grant = vi.spyOn(fakeBrowser.permissions, "request").mockImplementation(async () => false);
  expect(await chat.listRefs(new AbortController().signal)).toMatchObject([
    { tabId: 2, access: "needs-grant" },
    { tabId: 3, loaded: false },
    { tabId: 4, access: "unsupported" },
  ]);
  expect(contains).toHaveBeenCalledOnce();
  expect(await chat.toggleRef({ ...other, access: "needs-grant" })).toBe(false);
  expect(grant).toHaveBeenCalledWith({ origins: ["https://b.test/*"] });
  expect(inject).not.toHaveBeenCalled();
  expect(chat.state.refs).toEqual([]);
});

test("a selection is added with its page and number, sent with the question, then cleared", async () => {
  const { chat, page } = await setup();
  const select = (text: string) => page.selection()?.({ text, documentId: "doc-a" });
  expect(page.calls.watch).toEqual([{ tabId: 1, stopped: false }]);
  // A title change reports the same page again; the live connection is kept.
  page.switchTo(1);
  await tick();
  expect(page.calls.watch).toHaveLength(1);
  for (const text of ["one", "two", "three"]) {
    select(text);
    chat.addSelection();
  }
  chat.removeExcerpt(2);
  flush();
  expect(chat.state.excerpts.map(({ n, text }) => [n, text])).toEqual([
    [1, "one"],
    [3, "three"],
  ]);
  handle.mockResolvedValueOnce({ ok: false, reason: "failed" });
  expect(await chat.ask("Compare 1 and 3")).toBe(false);
  flush();
  expect(chat.state.excerpts).toHaveLength(2);
  expect(await chat.ask("Compare 1 and 3")).toBe(true);
  flush();
  expect(chat.state.excerpts).toEqual([]);
  const sent = handle.mock.calls.at(-1)?.[0];
  const parts = sent?.type === "send" ? sent.message.parts : [];
  expect(parts.filter((part) => part.type === "data-excerpt").map(({ data }) => data)).toEqual([
    { ...A, n: 1, text: "one", documentId: "doc-a" },
    { ...A, n: 3, text: "three", documentId: "doc-a" },
  ]);
  await chat.openExcerpt({ ...A, n: 1, text: "one", documentId: "doc-a" });
  expect(page.calls.highlight.at(-1)).toMatchObject({
    documentId: "doc-a",
    anchor: { start: "one", end: "one" },
  });
});

test("text from the context menu is taken once, after the conversation is restored", async () => {
  await store.put(conversation("a"));
  const key = `panel:excerpt:${windowId}`;
  const waiting = { ...A, at: 1, text: "from the menu" };
  await fakeBrowser.storage.session.set({ [selectionKey()]: "a", [key]: waiting });
  const { chat } = await setup();
  const added = () => {
    flush();
    return chat.state.excerpts.map(({ n, text, documentId }) => [n, text, documentId]);
  };
  await vi.waitFor(() => expect(added()).toEqual([[1, "from the menu", null]]));
  expect(chat.state.messages).toHaveLength(2);
  await vi.waitFor(async () => expect(await fakeBrowser.storage.session.get(key)).toEqual({}));
  // The change event for the one already read, another window's, then two in a row.
  await fakeBrowser.storage.session.set({ [key]: waiting });
  await fakeBrowser.storage.session.set({ [`panel:excerpt:${windowId + 1}`]: waiting });
  await fakeBrowser.storage.session.set({ [key]: { ...waiting, at: 2, text: "second" } });
  await fakeBrowser.storage.session.set({ [key]: { ...waiting, at: 3, text: "third" } });
  await vi.waitFor(() => expect(added()).toHaveLength(3));
  expect(added().slice(1)).toEqual([
    [2, "second", null],
    [3, "third", null],
  ]);
  await fakeBrowser.storage.session.set({ [key]: { ...waiting, at: 4, text: "" } });
  await vi.waitFor(() => {
    flush();
    expect(chat.state.error).toBe("excerpts-editable");
  });
  expect(added()).toHaveLength(3);
});

test("a selection follows the current page: late messages, lost access and lost documents end it", async () => {
  const { chat, page } = await setup();
  const old = page.selection();
  old?.({ text: "from A", documentId: "doc-a" });
  page.switchTo(B.tabId);
  flush();
  expect(chat.state.selection).toBeNull();
  await tick();
  old?.({ text: "late", documentId: "doc-a" });
  flush();
  expect(chat.state.selection).toBeNull();
  page.selection()?.({ text: "from B", documentId: "doc-b" });
  page.selection()?.(null);
  flush();
  expect(chat.state.selection).toBeNull();
  // The document went away, so the next change of the page connects again.
  page.switchTo(B.tabId);
  await tick();
  expect(page.calls.watch).toEqual([
    { tabId: 1, stopped: true },
    { tabId: 2, stopped: false },
    { tabId: 2, stopped: false },
  ]);
  page.revoke("https://b.test");
  expect(page.calls.watch.at(-1)?.stopped).toBe(true);
});

test("excerpts stop at ten or 6,000 characters, and a new conversation clears them", async () => {
  const { chat, page } = await setup();
  const add = (text: string) => {
    page.selection()?.({ text, documentId: "doc-a" });
    chat.addSelection();
    flush();
  };
  add("x".repeat(5999));
  add("😀 more");
  expect(chat.state).toMatchObject({ error: "excerpts-full", excerpts: [{ n: 1 }] });
  chat.removeExcerpt(1);
  add("x".repeat(6001));
  expect(chat.state.error).toBe("excerpts-cut");
  expect(chat.state.excerpts[0]?.text).toHaveLength(6000);
  await chat.newConversation();
  for (let i = 0; i < 11; i++) add(`text ${i}`);
  expect(chat.state.excerpts).toHaveLength(10);
  expect(chat.state.excerpts.map(({ n }) => n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(chat.state.error).toBe("excerpts-full");
});

test("send follows navigated references, removes closed ones and keeps the rest until switching", async () => {
  const { chat } = await setup();
  const tab = await fakeBrowser.tabs.create({ url: "https://new.test/", windowId });
  vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(async (id) => {
    if (id !== 2) throw Error("closed");
    return { ...tab, id, title: "New" };
  });
  vi.spyOn(fakeBrowser.permissions, "contains").mockImplementation(async () => true);
  for (const tabId of [2, 3, 4, 5]) expect(await chat.toggleRef({ ...other, tabId })).toBe(true);
  expect(await chat.toggleRef({ ...other, tabId: 6 })).toBe(false);
  expect(await chat.ask("Compare")).toBe(true);
  flush();
  const updated = { tabId: 2, title: "New", url: "https://new.test/" };
  expect(chat.state.messages[0]?.parts).toEqual([
    { type: "text", text: "Compare" },
    { type: "data-page", data: A },
    { type: "data-page", data: updated },
  ]);
  expect(chat.state.refs).toMatchObject([updated]);
  expect(chat.state.error).toBe("tabs-closed");
  await chat.newConversation();
  flush();
  expect(chat.state.refs).toEqual([]);
});

test("a pinned tab appears once while active and returns after switching back", async () => {
  const { chat, page } = await setup();
  const tab = await fakeBrowser.tabs.create({ url: B.url, windowId });
  vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(async () => ({
    ...tab,
    id: 2,
    title: B.title,
  }));
  vi.spyOn(fakeBrowser.permissions, "contains").mockImplementation(async () => true);
  await chat.toggleRef(other);
  page.switchTo(2);
  await tick();
  await chat.ask("One");
  flush();
  expect(chat.state.messages[0]?.parts.slice(1)).toEqual([{ type: "data-page", data: B }]);
  page.switchTo(1);
  await tick();
  await chat.ask("Two");
  flush();
  expect(chat.state.messages[0]?.parts.slice(1)).toEqual([
    { type: "data-page", data: A },
    { type: "data-page", data: B },
  ]);
});

test("switching chats drops a late grant and a delayed reference refresh", async () => {
  const { chat } = await setup();
  const approval = Promise.withResolvers<boolean>();
  vi.spyOn(fakeBrowser.permissions, "request").mockImplementation(() => approval.promise);
  const pending = chat.toggleRef({ ...other, access: "needs-grant" });
  await chat.newConversation();
  approval.resolve(true);
  expect(await pending).toBe(false);
  flush();
  expect(chat.state.refs).toEqual([]);
  await chat.toggleRef(other);
  const tab = await fakeBrowser.tabs.create({ url: B.url, windowId });
  const held = Promise.withResolvers<typeof tab>();
  vi.spyOn(fakeBrowser.permissions, "contains").mockImplementation(async () => true);
  vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(() => held.promise);
  const sending = chat.ask("Compare");
  await tick();
  await chat.newConversation();
  held.resolve({ ...tab, id: 2 });
  expect(await sending).toBe(false);
  expect(handle).not.toHaveBeenCalled();
  expect(chat.state.refs).toEqual([]);
});

test("changing the active tab leaves the current conversation on screen", async () => {
  const { chat, page } = await setup();
  await chat.ask("First?");
  flush();
  expect(chat.state.messages).toHaveLength(2);
  page.switchTo(B.tabId);
  await tick();
  expect(chat.state.target).toEqual(B);
  expect(chat.state.messages).toHaveLength(2);
  expect(handle).toHaveBeenCalledWith({
    type: "send",
    id: chat.state.conversationId,
    message: expect.objectContaining({
      metadata: expect.objectContaining({ windowId, kind: "question", mode: "qa" }),
      parts: [
        { type: "text", text: "First?" },
        { type: "data-page", data: A },
      ],
    }),
  });
  expect(page.calls.read).toHaveLength(0);
});

test("a window restores its own selection without subscribing to finished answers; a new window starts blank", async () => {
  await store.put(conversation("a"));
  const { chat } = await setup();
  await chat.selectConversation("a");
  expect(await fakeBrowser.storage.session.get(selectionKey())).toEqual({ [selectionKey()]: "a" });
  const reopened = await setup();
  await vi.waitFor(() => expect(reopened.chat.state.messages).toHaveLength(2));
  await fakeBrowser.windows.create({ focused: true });
  const other = await setup();
  expect(other.chat.state.conversationId).toBeNull();
  expect(other.chat.state.messages).toEqual([]);
  expect(ports).toHaveLength(0);
  expect(handle).not.toHaveBeenCalled();
  await chat.newConversation();
  expect(await fakeBrowser.storage.session.get(selectionKey())).toEqual({});
  expect(await store.list()).toHaveLength(1);
});

test("restoring a long chat validates only 50 messages and keeps tool results out of the store", async () => {
  const record = conversation("a");
  const tool: ChatPart = {
    type: "tool-read_tab",
    toolCallId: "read",
    input: { tabId: 1 },
    state: "output-available",
    output: "body",
  };
  const tabs: ChatPart = {
    type: "data-tabs",
    data: [{ ...B, loaded: true, access: "needs-grant" }],
  };
  record.messages = [
    ...Array.from({ length: 50 }, (_, i) => ({ ...user, id: String(i) })),
    user,
    { ...answer(), parts: [tool, tabs] },
  ];
  await store.put(record);
  const { chat } = await setup();
  const get = vi.spyOn(store, "get");
  await chat.selectConversation("a");
  flush();
  expect(get).toHaveBeenCalledWith("a", 50);
  expect(chat.state.hasEarlier).toBe(true);
  expect(chat.state.messages).toHaveLength(50);
  expect(chat.state.messages.at(-1)?.parts[0]).toMatchObject({ output: null });
  expect(chat.toolOutput("answer", "read")).toBe("body");
  expect(chat.toolFailed("answer", "read")).toBe(true);
  expect(chat.tabTitle("answer", B.tabId)).toBe(B.title);
  const visible = chat.state.messages[0];
  await chat.loadEarlier();
  flush();
  expect(chat.state.messages).toHaveLength(52);
  expect(chat.state.messages[2]).toBe(visible);
  expect(chat.state.hasEarlier).toBe(false);
  await chat.newConversation();
  expect(chat.toolOutput("answer", "read")).toBeUndefined();
});

test("a failed history read is visible as an error, not an empty conversation or partially parsed messages", async () => {
  const { chat } = await setup();
  await store.put(conversation("a"));
  await chat.openHistory();
  vi.spyOn(store, "list").mockRejectedValueOnce(new Error());
  await chat.openHistory();
  flush();
  expect(chat.state.error).toBe("history-error");
  expect(chat.state.history).toHaveLength(1);
  vi.spyOn(store, "get").mockRejectedValueOnce(new Error());
  await chat.selectConversation("a");
  flush();
  expect(chat.state.error).toBe("history-error");
  expect(chat.state.messages).toEqual([]);
});

test("a snapshot and all newer patches paint once per frame without duplicate text or wrong-run events", async () => {
  const { chat, page, port, paint } = await streaming();
  expect(port.postMessage).toHaveBeenCalledWith({ type: "attach", id: "a" });
  port.snapshot("First", 4);
  port.patch(4, "First");
  port.patch(5, "wrong", "old");
  port.patch(5, " part");
  port.patch(5, " duplicate");
  port.emit({
    type: "patch",
    runId: "run",
    seq: 6,
    changes: [
      { type: "part", index: 1, part: { type: "text", text: " second" } },
      { type: "part", index: 2, part: { type: "reasoning", text: "a" } },
      { type: "text", index: 2, text: "b" },
      { type: "progress", progress: { done: 1, total: 2 } },
    ],
  });
  expect(paint.pending()).toBe(1);
  expect(chat.state.messages.at(-1)?.parts).toEqual([{ type: "text", text: "" }]);
  paint.paint();
  expect(chat.state.messages.at(-1)?.parts).toEqual([
    { type: "text", text: "First part" },
    { type: "text", text: " second" },
    { type: "reasoning", text: "ab" },
  ]);
  expect(chat.state.streaming?.progress).toEqual({ done: 1, total: 2 });
  page.switchTo(B.tabId);
  port.emit({
    type: "patch",
    runId: "run",
    seq: 7,
    changes: [
      { type: "truncate", length: 1 },
      { type: "metadata", metadata: answer({ status: "running" }).metadata },
    ],
  });
  paint.paint();
  expect(chat.state.messages.at(-1)?.parts).toHaveLength(1);
  expect(port.disconnect).not.toHaveBeenCalled();
});

test("an unexpected disconnect reattaches, but closing a panel cancels its pending frames and retries", async () => {
  const { chat, port, paint } = await streaming();
  vi.useFakeTimers();
  port.snapshot("old");
  port.drop();
  expect(paint.pending()).toBe(0);
  await vi.advanceTimersByTimeAsync(200);
  const second = ports[1];
  expect(second?.postMessage).toHaveBeenCalledWith({ type: "attach", id: "a" });
  second?.snapshot("restored", 5);
  port.patch(6, "late");
  paint.paint();
  expect(chat.state.messages.at(-1)?.parts[0]).toMatchObject({ text: "restored" });
  second?.drop();
  disposers.pop()?.();
  await vi.advanceTimersByTimeAsync(5000);
  expect(ports).toHaveLength(2);
  expect(handle).not.toHaveBeenCalled();
});

test.each(["idle", "end"] as const)(
  "%s reloads the committed answer even before the last frame",
  async (type) => {
    const { chat, port, paint } = await streaming();
    port.snapshot("partial");
    await store.put(conversation("a", type === "idle" ? "interrupted" : ""));
    port.emit({ type });
    expect(paint.pending()).toBe(0);
    await vi.waitFor(() => expect(chat.state.streaming).toBeNull());
    expect(chat.state.messages.at(-1)?.metadata).toMatchObject({
      turn: { status: type === "idle" ? "interrupted" : "done" },
    });
    expect(ports).toHaveLength(1);
  },
);

test("A to B to A drops late snapshots, frames and end events even when the run ID is unchanged", async () => {
  const { chat, port, paint } = await streaming();
  await store.put(conversation("b"));
  port.snapshot("old");
  await chat.selectConversation("b");
  expect(port.disconnect).toHaveBeenCalledOnce();
  expect(paint.pending()).toBe(0);
  await chat.selectConversation("a");
  ports[1]?.snapshot("new");
  port.snapshot("old", 10);
  port.patch(11, "late");
  port.emit({ type: "end" });
  paint.paint();
  expect(chat.state.messages.at(-1)?.parts[0]).toMatchObject({ text: "new" });
  expect(handle).not.toHaveBeenCalled();
});

test("stop sends the exact answer and run and reloads the saved state; a late patch cannot overwrite it", async () => {
  const { chat, port, paint } = await streaming();
  port.snapshot("old");
  handle.mockImplementationOnce(async () => {
    await store.put({
      ...conversation("a"),
      messages: [user, answer({ status: "stopped" }, "kept")],
    });
    return { ok: true };
  });
  await chat.stop();
  expect(handle).toHaveBeenCalledWith({ type: "stop", id: "a", answerId: "answer", runId: "run" });
  port.patch(2, "late");
  paint.paint();
  expect(chat.state.messages.at(-1)?.parts[0]).toMatchObject({ text: "kept" });
  expect(chat.state.streaming).toBeNull();
});

test("history wakes the worker before reading the index, refreshes on other windows' writes and removes deleted rows", async () => {
  const { chat } = await setup();
  await store.put(conversation("a"));
  await chat.selectConversation("a");
  const list = vi.spyOn(store, "list");
  await chat.openHistory();
  expect(handle).toHaveBeenCalledWith({ type: "running" });
  expect(handle).toHaveBeenCalledBefore(list);
  await store.put(conversation("a", "running"));
  channel.postMessage({ id: "a", status: "running", updatedAt: 2 });
  await vi.waitFor(() => {
    expect(chat.state.history[0]?.status).toBe("running");
    expect(chat.state.streaming?.messageId).toBe("answer");
  });
  await chat.deleteConversation("a");
  flush();
  expect(chat.state.history).toEqual([]);
  expect(chat.state.conversationId).toBeNull();
  expect(ports[0]?.disconnect).toHaveBeenCalledOnce();
  chat.closeHistory();
});

test("clearing all chats detaches, drops late events and starts the next question with a new ID", async () => {
  const { chat, port, paint } = await streaming();
  port.snapshot("old");
  await chat.clearAll();
  port.patch(2, "late");
  paint.paint();
  expect(chat.state.messages).toEqual([]);
  expect(await store.list()).toEqual([]);
  expect(await chat.ask("Again?")).toBe(true);
  flush();
  expect(chat.state.conversationId).not.toBe("a");
  expect(chat.state.messages).toHaveLength(2);
  channel.postMessage({ cleared: true });
  await vi.waitFor(() => expect(chat.state.messages).toEqual([]));
});

test("no page means no probe or prompt at send; a remembered Agent preference never changes summary mode", async () => {
  await fakeBrowser.storage.local.set({ "panel:mode": "agent" });
  const { chat, page } = await setup();
  expect(chat.state.mode).toBe("agent");
  chat.setIncludePage(false);
  await chat.ask("Explain");
  expect(handle.mock.calls[0]?.[0]).toMatchObject({
    message: { parts: [{ type: "text", text: "Explain" }], metadata: { mode: "agent" } },
  });
  await chat.summarize();
  expect(handle.mock.calls[1]?.[0]).toMatchObject({
    message: {
      metadata: { mode: "qa", kind: "summary" },
      parts: [{ type: "text" }, { type: "data-page", data: A }],
    },
  });
  expect(page.calls.read).toHaveLength(0);
  expect(page.calls.requestAccess).toHaveLength(0);
  chat.setMode("qa");
  expect(await fakeBrowser.storage.local.get("panel:mode")).toEqual({ "panel:mode": "qa" });
});

test("a test result or a setting that says no tool calls disables Agent for this model", async () => {
  const { chat, setModels } = await setup();
  chat.setMode("agent");
  const tested = (toolCalls: boolean) => ({
    [PROVIDER_ID]: { keys: {}, models: { test: { ok: true, toolCalls, testedAt: 1 } } },
  });
  setModels(modelsRead(undefined, undefined, tested(false)));
  await vi.waitFor(() => expect(chat.state.toolSupport).toBe(false));
  await chat.ask("question", "agent");
  expect(handle.mock.calls[0]?.[0]).toMatchObject({ message: { metadata: { mode: "qa" } } });
  setModels(modelsRead(undefined, undefined, tested(true)));
  await vi.waitFor(() => expect(chat.state.mode).toBe("agent"));
  const declared = testProvider({
    models: [testModel("test", { prefs: { ...testModel().prefs, tools: "no" } })],
  });
  setModels(modelsRead([declared], undefined, tested(true)));
  await vi.waitFor(() => expect(chat.state.mode).toBe("qa"));
});

test("choosing a model and an effort writes the global choice at once", async () => {
  const { chat } = await setup();
  await fakeBrowser.storage.local.set({
    [CHOICE_KEY]: { selected: null, effort: { "p/x": "low" } },
  });
  const ref = { provider: PROVIDER_ID, model: "vendor/m" };
  await chat.selectModel(ref);
  await chat.setEffort(ref, "high");
  expect((await fakeBrowser.storage.local.get(CHOICE_KEY))[CHOICE_KEY]).toEqual({
    selected: ref,
    effort: { "p/x": "low", [`${PROVIDER_ID}/vendor/m`]: "high" },
  });
  await chat.setEffort(ref, null);
  expect((await fakeBrowser.storage.local.get(CHOICE_KEY))[CHOICE_KEY]).toEqual({
    selected: ref,
    effort: { "p/x": "low" },
  });
});

test("without a usable model or with unreadable settings nothing is sent, and the two are told apart", async () => {
  const disabled = testProvider({ models: [testModel("test", { enabled: false })] });
  for (const [settings, error] of [
    [modelsRead([]), "no-provider"],
    [modelsRead([disabled]), "no-provider"],
    [{ status: "unreadable" }, "settings-unreadable"],
  ] as const) {
    const { chat, page } = await setup(settings);
    expect(await chat.summarize()).toBe(false);
    flush();
    expect(chat.state.error).toBe(error);
    expect(page.calls.read).toHaveLength(0);
  }
  expect(handle).not.toHaveBeenCalled();
});

test("a double click, busy reply or lost receipt leaves the draft intact without creating a selection", async () => {
  const { chat } = await setup();
  handle.mockResolvedValueOnce({ ok: false, reason: "busy" });
  const first = chat.ask("Keep this");
  expect(await chat.ask("Keep this")).toBe(false);
  expect(await first).toBe(false);
  flush();
  expect(chat.state.error).toBe("busy");
  handle.mockRejectedValueOnce(new Error());
  expect(await chat.ask("Keep this")).toBe(false);
  flush();
  expect(chat.state.error).toBe("not-sent");
  expect(chat.state.conversationId).toBeNull();
  expect(handle).toHaveBeenCalledTimes(2);
});

test("a page access request stays in the click, and revocation cancels a pending outline read", async () => {
  const { chat, page } = await setup();
  page.revoke("https://a.test");
  page.answerRequests("denied");
  const sending = chat.summarize();
  expect(page.calls.requestAccess).toHaveLength(1);
  expect(await sending).toBe(false);
  expect(handle).not.toHaveBeenCalled();
  page.answerRequests("granted");
  await chat.grant();
  const held = Promise.withResolvers<void>();
  page.holdReads(held.promise);
  const read = chat.read();
  await tick();
  page.revoke("https://a.test");
  held.resolve();
  await read;
  flush();
  expect(page.calls.read[0]?.signal.aborted).toBe(true);
  expect(chat.state.doc).toEqual({ status: "no-access", how: "grant-button" });
});

test("a source activates its own tab and exact document, falling back to an excerpt if the document is gone", async () => {
  const { chat, page } = await setup();
  const citation: Source = {
    ...B,
    label: 1,
    chunkId: "c1",
    documentId: "doc-b",
    snapshotId: "s",
    anchor: { start: "a", end: "b" },
    excerpt: "Intro",
  };
  expect(await chat.openCitation(citation)).toBe("shown");
  expect(page.adapter.current()).toEqual(B);
  expect(page.calls.highlight[0]?.documentId).toBe("doc-b");
  expect(await chat.openCitation({ ...citation, documentId: "gone" })).toEqual({
    fallback: "content-changed",
    excerpt: "Intro",
  });
  page.onHighlight(() => "ambiguous");
  expect(await chat.openCitation(citation)).toEqual({ fallback: "ambiguous", excerpt: "Intro" });
  const moment = { ...citation, time: { start: 80, end: 120 } };
  expect(await chat.openCitation(moment)).toBe("shown");
  expect(page.calls.seek[0]?.seconds).toBe(80);
  expect(await chat.openCitation({ ...moment, url: "https://b.test/other" })).toEqual({
    fallback: "other-page",
    excerpt: "Intro",
  });
});

async function waiting(reason: "grant" | "load", tabId = B.tabId) {
  const request = answer({ status: "waiting" });
  request.parts = [
    {
      type: "tool-read_tab",
      toolCallId: "tool",
      state: "approval-requested",
      approval: { id: "approval" },
      input: { tabId },
    },
    { type: "data-approval", data: { ...B, tabId, reason, toolCallId: "tool" } },
  ];
  const question: ChatMessage = { ...user, metadata: { windowId, mode: "agent", createdAt: 1 } };
  await store.put({ ...conversation("a", "waiting"), messages: [question, request] });
  const { chat } = await setup();
  await chat.selectConversation("a");
  return chat;
}

test("only a user grant approves a waiting tool; skip never requests permission", async () => {
  const chat = await waiting("grant");
  const prompt = vi
    .spyOn(fakeBrowser.permissions, "request")
    .mockImplementationOnce(async () => false)
    .mockImplementationOnce(async () => true);
  const permission = chat.decide("answer", "approval", true);
  expect(prompt).toHaveBeenCalledWith({ origins: ["https://b.test/*"] });
  await permission;
  expect(handle).not.toHaveBeenCalled();
  await chat.decide("answer", "approval", true);
  expect(handle).toHaveBeenCalledWith({
    type: "decide",
    id: "a",
    answerId: "answer",
    approvalId: "approval",
    approved: true,
  });
  await chat.decide("answer", "approval", false);
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(handle.mock.calls.at(-1)?.[0]).toMatchObject({ approved: false });
});

test("a discarded tab waits for its own completion; a live tab is never reloaded", async () => {
  const tab = await fakeBrowser.tabs.create({ url: B.url });
  const tabId = tab.id ?? 0;
  const chat = await waiting("load", tabId);
  vi.spyOn(fakeBrowser.tabs, "get").mockImplementationOnce(async () => ({
    ...tab,
    discarded: true,
  }));
  const reload = vi.spyOn(fakeBrowser.tabs, "reload").mockImplementation(async () => undefined);
  const approval = chat.decide("answer", "approval", true);
  await tick();
  expect(reload).toHaveBeenCalledWith(tabId);
  await fakeBrowser.tabs.onUpdated.trigger(tabId + 1, { status: "complete" }, tab);
  expect(handle).not.toHaveBeenCalled();
  await fakeBrowser.tabs.onUpdated.trigger(tabId, { status: "complete" }, tab);
  await approval;
  expect(handle.mock.calls[0]?.[0]).toMatchObject({ approved: true });
  await chat.decide("answer", "approval", true);
  expect(reload).toHaveBeenCalledOnce();
});

test("the load deadline releases listeners and switching away cancels approval before reload", async () => {
  const tab = await fakeBrowser.tabs.create({ url: B.url });
  const chat = await waiting("load", tab.id);
  vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(async () => ({ ...tab, discarded: true }));
  const reload = vi.spyOn(fakeBrowser.tabs, "reload").mockImplementation(async () => undefined);
  const removed = vi.spyOn(fakeBrowser.tabs.onUpdated, "removeListener");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const approval = chat.decide("answer", "approval", true);
  await vi.advanceTimersByTimeAsync(14_999);
  expect(handle).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await approval;
  expect(handle).toHaveBeenCalledOnce();
  expect(removed).toHaveBeenCalledOnce();
  const late = chat.decide("answer", "approval", true);
  await chat.newConversation();
  await late;
  expect(reload).toHaveBeenCalledOnce();
  expect(handle).toHaveBeenCalledOnce();
});

test("a delayed receipt never reopens the previous conversation after a selection change", async () => {
  const { chat } = await setup();
  const held = Promise.withResolvers<protocol.Reply>();
  handle.mockReturnValueOnce(held.promise);
  const first = chat.ask("First?");
  await tick();
  expect(handle).toHaveBeenCalledOnce();
  await chat.newConversation();
  held.resolve({ ok: true });
  expect(await first).toBe(false);
  flush();
  expect(chat.state.conversationId).toBeNull();
  expect(chat.state.sending).toBe(false);
  expect(await fakeBrowser.storage.session.get(selectionKey())).toEqual({});
});

test("a grant arriving after stop cannot continue the cancelled answer", async () => {
  const chat = await waiting("grant");
  const grant = Promise.withResolvers<boolean>();
  vi.spyOn(fakeBrowser.permissions, "request").mockImplementation(() => grant.promise);
  const approval = chat.decide("answer", "approval", true);
  await store.put({ ...conversation("a"), messages: [user, answer({ status: "stopped" })] });
  await chat.stop();
  grant.resolve(true);
  await approval;
  expect(handle.mock.calls.map(([cmd]) => cmd.type)).toEqual(["stop"]);
});

test("an idle port and an unchanged stale checkpoint never form an attach loop", async () => {
  const { chat, port } = await streaming();
  port.emit({ type: "idle" });
  await vi.waitFor(() =>
    expect(ports.length > 1 || chat.state.error === "history-error").toBe(true),
  );
  expect(ports).toHaveLength(1);
  expect(chat.state.error).toBe("history-error");
});

test("resume uses this window, not the one that sent the original question", async () => {
  const { chat } = await setup();
  await store.put(conversation("a", "interrupted"));
  await chat.selectConversation("a");
  await chat.resume("answer");
  expect(handle).toHaveBeenCalledWith({ type: "resume", id: "a", answerId: "answer", windowId });
});

test("files are stored before the message is sent, kept while the outcome is unknown, removed on a refusal", async () => {
  const add = vi.spyOn(store, "addFiles").mockResolvedValue();
  const remove = vi.spyOn(store, "removeFiles").mockResolvedValue();
  const { chat } = await setup();
  await chat.addFiles([new File(["a,b"], "a.csv")]);
  flush();
  const id = chat.state.files[0]?.id;
  for (const reason of ["failed", "busy"] as const) {
    handle.mockResolvedValueOnce({ ok: false, reason });
    expect(await chat.ask("Sum it")).toBe(false);
    flush();
    expect(chat.state.files).toHaveLength(1);
    expect(remove).toHaveBeenCalledTimes(reason === "busy" ? 1 : 0);
  }
  expect(remove).toHaveBeenCalledWith([id]);
  add.mockRejectedValueOnce(new Error("disk full"));
  handle.mockClear();
  expect(await chat.ask("Sum it")).toBe(false);
  flush();
  expect(chat.state.error).toBe("not-sent");
  expect(handle).not.toHaveBeenCalled();
  expect(await chat.ask("Sum it")).toBe(true);
  flush();
  expect(chat.state.files).toEqual([]);
  const sent = handle.mock.calls.at(-1)?.[0];
  expect(sent).toMatchObject({
    message: {
      parts: expect.arrayContaining([
        {
          type: "data-file",
          data: { id, kind: "text", name: "a.csv", mediaType: "text/plain", bytes: 3 },
        },
      ]),
    },
  });
  expect(add.mock.lastCall?.[0]).toBe(sent && "id" in sent && sent.id);
});

test("a page that cannot be captured says so; switching the conversation calls a capture off", async () => {
  const { chat } = await setup();
  const inject = vi.spyOn(fakeBrowser.scripting, "executeScript");
  inject.mockRejectedValueOnce(new Error("blocked"));
  await chat.capture();
  flush();
  expect(chat.state).toMatchObject({ error: "capture-failed", capturing: false, files: [] });
  inject.mockImplementationOnce(() => new Promise<never>(() => undefined));
  const waiting = chat.capture();
  await tick();
  flush();
  expect(chat.state.capturing).toBe(true);
  await chat.newConversation();
  await waiting;
  flush();
  expect(chat.state).toMatchObject({ error: null, capturing: false });
});

test("expired video handoffs are retired without replacing a draft or sending anything", async () => {
  const { chat } = await setup();
  const key = `panel:video:${windowId}`;
  await fakeBrowser.storage.session.set({
    [key]: {
      at: Date.now() - 61000,
      tabId: 1,
      documentId: "doc-a",
      key: "youtube:aaaaaaaaaaa:1",
      revision: crypto.randomUUID(),
    },
  });
  await tick();
  expect(chat.state.error).toBe("video-changed");
  expect(await fakeBrowser.storage.session.get(key)).toEqual({});
  expect(handle).not.toHaveBeenCalled();
});

const videoTab = {
  tabId: 9,
  title: "Test video",
  url: "https://www.youtube.com/watch?v=aaaaaaaaaaa",
};
const videoRef = () => ({
  at: Date.now(),
  tabId: 9,
  documentId: "doc-9",
  key: "youtube:aaaaaaaaaaa:1",
  revision: "r1",
});
const videoPreview = { text: "Only this chapter", start: 0, origin: "https://www.youtube.com" };

test("video handoff takes only the chosen reference, preserves a parked draft and never sends on arrival", async () => {
  const { chat, page } = await setup();
  vi.spyOn(video, "resolveVideoHandoff").mockResolvedValue(videoPreview);
  page.selection()?.({ text: "Original selection", documentId: "doc-a" });
  chat.addSelection();
  await chat.addFiles([new File(["file words"], "before.txt", { type: "text/plain" })]);
  page.add({ tab: videoTab, access: "granted", doc: fakeDoc(videoTab.url), documentId: "doc-9" });
  page.switchTo(9);
  const ref = { ...videoRef(), chapterIndex: 0 };
  await fakeBrowser.storage.session.set({ [video.videoInboxKey(windowId)]: ref });
  await tick();
  flush();
  expect(chat.state.videoOffer?.text).toBe(videoPreview.text);
  expect(chat.state.excerpts).toHaveLength(1);
  expect(chat.state.files).toHaveLength(1);
  expect(handle).not.toHaveBeenCalled();
  expect(chat.takeVideo("Old draft", true)).toBe(true);
  flush();
  expect(chat.state.files).toHaveLength(0);
  expect(chat.state.excerpts).toHaveLength(0);
  page.switchTo(1);
  expect(await chat.ask("Should not leave")).toBe(false);
  expect(handle).not.toHaveBeenCalled();
  page.switchTo(9);
  chat.setIncludePage(false);
  expect(await chat.ask("Why?")).toBe(true);
  const cmd = handle.mock.calls[0]?.[0];
  expect(cmd).toMatchObject({
    type: "send",
    video: { ref },
    message: { parts: [{ type: "text", text: "Why?" }] },
  });
  expect(JSON.stringify(cmd)).not.toContain(videoPreview.text);
  flush();
  expect(chat.state.video).toBeUndefined();
  expect(chat.returnToDraft()).toBe("Old draft");
  flush();
  expect(chat.state.excerpts[0]?.text).toBe("Original selection");
  expect(chat.state.files[0]?.name).toBe("before.txt");
  expect(chat.state.video).toBeUndefined();
});

test("changing conversations cancels an in-flight video preview", async () => {
  const { chat } = await setup();
  const pending = Promise.withResolvers<typeof videoPreview>();
  const lookup = vi.spyOn(video, "resolveVideoHandoff").mockReturnValue(pending.promise);
  await fakeBrowser.storage.session.set({ [video.videoInboxKey(windowId)]: videoRef() });
  await vi.waitFor(() => expect(lookup).toHaveBeenCalled());
  await chat.newConversation();
  pending.resolve(videoPreview);
  await tick();
  flush();
  expect(chat.state.videoOffer).toBeUndefined();
  expect(chat.state.video).toBeUndefined();
});
