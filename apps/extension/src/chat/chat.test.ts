import "fake-indexeddb/auto";
import { ask, summarize } from "@sidesloth/core";
import type { Llm, ProviderConfig, StreamRequest } from "@sidesloth/llm";
import { createFakeLlm, type FakeTurn } from "@sidesloth/llm/testing";
import { openDB } from "idb";
import { flush as applyWrites, createRoot } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { createChatStore } from "../platform/chat-store";
import type { SettingsRead } from "../platform/settings";
import { createFakePageAccess, fakeDoc } from "../testing/fake-page-access";
import { type Chat, createChat } from "./chat";
import type { Frames } from "./stream-text";
import type { ChatDeps } from "./types";

const provider: ProviderConfig = {
  kind: "openai-compatible",
  baseURL: "https://provider.test/v1",
  apiKey: "k",
  mainModel: "m",
  cheapModel: null,
};
const configured: SettingsRead = { status: "ok", settings: { version: 1, provider } };

const A = { tabId: 1, url: "https://a.test/page", title: "A" };
const B = { tabId: 2, url: "https://b.test/page", title: "B" };

/** Frames that only paint when the test says so. */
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
    },
    pending: () => queue.size,
  };
}

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

let dbs = 0;
const dbName = () => `chat-test-${dbs}`;

/** Every message record as the database holds it, without ChatStore.open's repairs. */
async function saved(name: string) {
  const db = await openDB(name);
  try {
    const all = await db.getAll("messages");
    return all.map((m) => [m.role, m.text, m.status, m.error] as const).sort();
  } finally {
    db.close();
  }
}

/** A model that keeps streaming after its abort signal fires, so late events reach the chat. */
function ignoringAbort(llm: Llm) {
  const late = { chunks: 0 };
  const wrapped: Llm = {
    async *stream(req) {
      const open = new AbortController().signal;
      for await (const event of llm.stream({ ...req, signal: open })) {
        if (req.signal.aborted && event.type === "text") late.chunks++;
        yield event;
      }
    },
  };
  return { wrapped, late };
}

function setup(
  script: FakeTurn[] | ((req: StreamRequest, i: number) => FakeTurn),
  settings = configured,
  store = createChatStore(`chat-test-${++dbs}`),
  wrap: (llm: Llm) => Llm = (llm) => llm,
  overrides: Partial<Pick<ChatDeps, "now" | "newId" | "flows">> = {},
) {
  const page = createFakePageAccess();
  page.add({ tab: A, access: "granted", doc: fakeDoc(A.url), documentId: "doc-a" });
  page.add({ tab: B, access: "granted", doc: fakeDoc(B.url, ["Other page"]), documentId: "doc-b" });
  page.switchTo(A.tabId);
  const llm = createFakeLlm(script);
  const paint = manualFrames();
  let chat!: Chat;
  createRoot((dispose) => {
    disposers.push(dispose);
    chat = createChat({
      page: page.adapter,
      store,
      settings: () => settings,
      llmFor: () => wrap(llm),
      language: () => "en",
      flows: async () => ({ summarize, ask }),
      frames: paint.frames,
      ...overrides,
    });
  });
  return { page, llm, paint, chat, store };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function gated() {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { gate: () => gate, open: () => open() };
}

test("a summary reads the page once, streams at most once per frame and ends done with citations", async () => {
  let release: () => void = () => undefined;
  let step = 0;
  const { chat, page, paint } = setup([
    {
      text: ["Intro [1]", " and", " body [2]."],
      gate: () =>
        step++ === 0
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              release = resolve;
            }),
    },
  ]);
  await flush();
  const running = chat.summarize();
  await vi.waitFor(() => expect(paint.pending()).toBe(1));
  expect(chat.state.messages[0]?.text).toBe("");
  paint.paint();
  applyWrites();
  expect(chat.state.messages[0]?.text).toBe("Intro [1](cite:1)");
  release();
  await vi.waitFor(() => expect(step).toBe(3));
  release();
  await running;
  paint.paint();
  applyWrites();
  const [message] = chat.state.messages;
  expect(message).toMatchObject({
    role: "assistant",
    kind: "summary",
    status: "done",
    text: "Intro [1](cite:1) and body [2](cite:2).",
  });
  expect(message?.citations.map((c) => c.chunkId)).toEqual(["c1", "c2"]);
  expect(message?.calls).toHaveLength(1);
  expect(page.calls.read).toHaveLength(1);
  expect(chat.state.doc.status).toBe("ready");
  expect(chat.state.streaming).toBeNull();
});

test("A to B to A: B never sees A's late text, and A reuses its cached snapshot", async () => {
  const held = gated();
  const { chat, page, llm, paint } = setup([
    { text: ["late ", "text"], gate: held.gate },
    { text: ["B answer"] },
  ]);
  await flush();
  const running = chat.summarize();
  await vi.waitFor(() => expect(llm.calls).toHaveLength(1));
  page.switchTo(B.tabId);
  await flush();
  expect(llm.calls[0]?.signal.aborted).toBe(true);
  held.open();
  await running;
  paint.paint();
  expect(chat.state.target?.url).toBe(B.url);
  expect(chat.state.messages).toEqual([]);

  await chat.summarize();
  paint.paint();
  expect(chat.state.messages.map((m) => m.text)).toEqual(["B answer"]);

  page.switchTo(A.tabId);
  await flush();
  expect(chat.state.doc.status).toBe("ready");
  await vi.waitFor(() =>
    expect(chat.state.messages.map((m) => [m.text, m.status])).toEqual([["", "stopped"]]),
  );
  expect(page.calls.read.map((r) => r.tab.url)).toEqual([A.url, B.url]);
});

test("stop marks the answer stopped and nothing more is written", async () => {
  const held = gated();
  const { chat, llm, paint } = setup([{ text: ["first ", "second"], gate: held.gate }]);
  await flush();
  const running = chat.ask("What is it?");
  await vi.waitFor(() => expect(llm.calls).toHaveLength(1));
  chat.stop();
  held.open();
  await running;
  paint.paint();
  expect(chat.state.messages.map((m) => [m.role, m.text, m.status])).toEqual([
    ["user", "What is it?", "done"],
    ["assistant", "", "stopped"],
  ]);
  expect(llm.calls[0]?.signal.aborted).toBe(true);
});

test("revoking the site mid-summary aborts both running groups and asks for access again", async () => {
  const held = gated();
  const long = Array.from({ length: 40 }, (_, i) => `Part ${i}. ${"Long text here. ".repeat(250)}`);
  const { chat, page, llm, paint } = setup(() => ({ text: ["x"], gate: held.gate }));
  page.add({ tab: A, access: "granted", doc: fakeDoc(A.url, long), documentId: "doc-a" });
  await flush();
  const running = chat.summarize();
  await vi.waitFor(() => expect(llm.calls).toHaveLength(2));
  page.revoke("https://a.test");
  expect(llm.calls.every((call) => call.signal.aborted)).toBe(true);
  held.open();
  await running;
  paint.paint();
  expect(chat.state.messages[0]?.status).toBe("stopped");
  expect(chat.state.access).toBe("needs-grant");
  expect(chat.state.doc).toEqual({ status: "no-access", how: "grant-button" });
  expect(llm.calls.filter((call) => call.tier === "main")).toHaveLength(0);
});

test("without a provider or with unreadable settings nothing is sent, and the two are told apart", async () => {
  for (const [settings, error] of [
    [{ status: "ok", settings: { version: 1, provider: null } }, "no-provider"],
    [{ status: "unreadable" }, "settings-unreadable"],
  ] as const) {
    const { chat, llm, page } = setup([{ text: ["never"] }], settings);
    await flush();
    await chat.summarize();
    expect(chat.state.error).toBe(error);
    expect(llm.calls).toHaveLength(0);
    expect(page.calls.read).toHaveLength(0);
  }
});

test("on a page without access the prompt is the first thing the click does, and a refusal stops there", async () => {
  const { chat, page, llm } = setup([{ text: ["ok"] }]);
  page.add({ tab: A, access: "needs-grant", doc: fakeDoc(A.url), documentId: "doc-a" });
  page.switchTo(A.tabId);
  await flush();
  page.answerRequests("denied");
  const running = chat.summarize();
  expect(page.calls.requestAccess).toHaveLength(1);
  await running;
  expect(chat.state.doc).toEqual({ status: "no-access", how: "grant-button" });
  expect(page.calls.read).toHaveLength(0);
  expect(llm.calls).toHaveLength(0);
});

test("a citation highlights in its own document, and falls back to the excerpt when it cannot", async () => {
  const { chat, page, paint } = setup([{ text: ["See [1]."] }]);
  await flush();
  await chat.summarize();
  paint.paint();
  const [citation] = chat.state.messages[0]?.citations ?? [];
  if (!citation) throw new Error("missing citation");
  expect(await chat.openCitation(citation)).toBe("shown");
  expect(page.calls.highlight.at(-1)?.documentId).toBe("doc-a");

  page.onHighlight(() => "ambiguous");
  expect(await chat.openCitation(citation)).toEqual({
    fallback: "ambiguous",
    excerpt: citation.excerpt,
  });
  page.onHighlight(() => "gone");
  expect(await chat.openCitation(citation)).toEqual({
    fallback: "content-changed",
    excerpt: citation.excerpt,
  });
  page.onHighlight((documentId) => (documentId ? "shown" : "not-found"));
  expect(await chat.openCitation({ ...citation, snapshotId: "older" })).toEqual({
    fallback: "content-changed",
    excerpt: citation.excerpt,
  });
  expect(page.calls.highlight.at(-1)?.documentId).toBeNull();
  page.switchTo(B.tabId);
  await flush();
  expect(await chat.openCitation(citation)).toEqual({
    fallback: "other-page",
    excerpt: citation.excerpt,
  });
});

test("a follow-up carries the finished question and answer", async () => {
  const { chat, llm, paint } = setup([{ text: ["First [1]."] }, { text: ["Second."] }]);
  await flush();
  await chat.ask("What is first?");
  paint.paint();
  await chat.ask("And then?");
  paint.paint();
  const messages = llm.calls[1]?.messages ?? [];
  expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  expect(messages[1]?.content).toBe("First [1](cite:1).");
  expect(messages[2]?.content).toBe("And then?");
});

test("a conversation survives closing the panel: the streaming answer comes back stopped with its text", async () => {
  let calls = 0;
  const never = new Promise<void>(() => undefined);
  const first = setup([
    { text: ["partial ", "more"], gate: () => (calls++ === 0 ? Promise.resolve() : never) },
  ]);
  await flush();
  void first.chat.summarize();
  await vi.waitFor(() => expect(first.paint.pending()).toBe(1));
  first.paint.paint();
  // The streaming text is saved within a second, before the panel closes.
  await vi.waitFor(
    async () => {
      const { messages } = await first.store.open(A.url, "A");
      expect(messages[0]?.text).toBe("partial ");
    },
    { timeout: 2000 },
  );
  for (const dispose of disposers.splice(0)) dispose();
  const again = setup([], configured, first.store);
  await vi.waitFor(() => expect(again.chat.state.messages).toHaveLength(1));
  expect(again.chat.state.messages[0]).toMatchObject({ status: "stopped", text: "partial " });
});

test("a question and its answer are both saved whole, not only shown", async () => {
  const { chat, paint } = setup([{ text: ["First [1]."] }]);
  const name = dbName();
  await flush();
  await chat.ask("What is first?");
  paint.paint();
  const expected = [
    ["assistant", "First [1](cite:1).", "done", null],
    ["user", "What is first?", "done", null],
  ];
  expect(chat.state.messages.map((m) => [m.role, m.text, m.status, m.error]).sort()).toEqual(
    expected,
  );
  await vi.waitFor(async () => expect(await saved(name)).toEqual(expected));
});

test("an answer that ends before its last frame paints saves the last text, citations and calls", async () => {
  const { chat, paint, store } = setup([{ text: ["Intro [1]", " end [2]."] }]);
  await flush();
  await chat.summarize();
  // No frame has painted: the end event alone must carry the tail into storage.
  expect(paint.pending()).toBe(0);
  await vi.waitFor(async () => {
    const { messages } = await store.open(A.url, "A");
    expect(messages[0]).toMatchObject({
      status: "done",
      text: "Intro [1](cite:1) end [2](cite:2).",
    });
    expect(messages[0]?.citations.map((c) => c.chunkId)).toEqual(["c1", "c2"]);
    expect(messages[0]?.calls).toHaveLength(1);
  });
});

test("a stream that fails midway keeps its text and saves the error", async () => {
  const { chat } = setup([{ text: ["Partial [1]."], error: "server" }]);
  const name = dbName();
  await flush();
  await chat.summarize();
  expect(chat.state.messages[0]).toMatchObject({
    status: "error",
    error: "server",
    text: "Partial [1](cite:1).",
  });
  await vi.waitFor(async () =>
    expect(await saved(name)).toEqual([["assistant", "Partial [1](cite:1).", "error", "server"]]),
  );
});

test("stop saves the answer as stopped at once, and the late stream does not overwrite it", async () => {
  const held = gated();
  const { chat, llm } = setup(
    [{ text: ["first ", "second"], gate: held.gate }],
    configured,
    undefined,
    (inner) => ignoringAbort(inner).wrapped,
  );
  const name = dbName();
  await flush();
  const running = chat.ask("What is it?");
  await vi.waitFor(() => expect(llm.calls).toHaveLength(1));
  chat.stop();
  // The raw record, not ChatStore.open, which would turn streaming into stopped anyway.
  await vi.waitFor(async () =>
    expect(await saved(name)).toEqual([
      ["assistant", "", "stopped", null],
      ["user", "What is it?", "done", null],
    ]),
  );
  held.open();
  await running;
  await flush();
  expect(await saved(name)).toEqual([
    ["assistant", "", "stopped", null],
    ["user", "What is it?", "done", null],
  ]);
});

test("A to B to A with a model that ignores the abort: A's late events reach the chat and are dropped", async () => {
  const held = gated();
  let late = { chunks: 0 };
  const { chat, page, paint, llm } = setup(
    [{ text: ["late ", "text"], gate: held.gate }, { text: ["B answer"] }],
    configured,
    undefined,
    (inner) => {
      const made = ignoringAbort(inner);
      late = made.late;
      return made.wrapped;
    },
  );
  const name = dbName();
  await flush();
  const running = chat.summarize();
  await vi.waitFor(() => expect(llm.calls).toHaveLength(1));
  page.switchTo(B.tabId);
  await flush();
  held.open();
  await running;
  // The scenario is real only if the old run's text arrived after the abort.
  expect(late.chunks).toBe(2);
  paint.paint();
  expect(chat.state.messages).toEqual([]);
  await chat.summarize();
  paint.paint();
  expect(chat.state.messages.map((m) => m.text)).toEqual(["B answer"]);
  page.switchTo(A.tabId);
  await vi.waitFor(() =>
    expect(chat.state.messages.map((m) => [m.text, m.status])).toEqual([["", "stopped"]]),
  );
  expect(await saved(name)).toEqual([
    ["assistant", "", "stopped", null],
    ["assistant", "B answer", "done", null],
  ]);
});

test("after every chat is deleted, nothing old is shown and the next question carries no history", async () => {
  const { chat, llm, paint } = setup([{ text: ["First."] }, { text: ["Second."] }]);
  const name = dbName();
  await flush();
  await chat.ask("What is first?");
  paint.paint();
  await chat.clearAll();
  applyWrites();
  expect(chat.state.messages).toEqual([]);
  await chat.ask("And then?");
  paint.paint();
  expect(llm.calls[1]?.messages.map((m) => m.role)).toEqual(["user"]);
  expect(chat.state.messages.map((m) => m.text)).toEqual(["And then?", "Second."]);
  await vi.waitFor(async () =>
    expect(await saved(name)).toEqual([
      ["assistant", "Second.", "done", null],
      ["user", "And then?", "done", null],
    ]),
  );
});

test("a stream that ignores the abort writes nothing back after every chat is deleted", async () => {
  const held = gated();
  let step = 0;
  const { chat, paint } = setup(
    [{ text: ["first ", "second"], gate: () => (step++ === 0 ? Promise.resolve() : held.gate()) }],
    configured,
    undefined,
    (inner) => ignoringAbort(inner).wrapped,
  );
  const name = dbName();
  await flush();
  const running = chat.ask("What is it?");
  await vi.waitFor(() => expect(paint.pending()).toBe(1));
  // The painted text schedules a delayed save, which the delete must cancel.
  paint.paint();
  await chat.clearAll();
  held.open();
  await running;
  paint.paint();
  await new Promise((resolve) => setTimeout(resolve, 1100));
  // The raw records, not ChatStore.open, which would turn streaming into stopped.
  expect(await saved(name)).toEqual([]);
  applyWrites();
  expect(chat.state.messages).toEqual([]);
  expect(chat.state.streaming).toBeNull();
});

test("deleting every chat in one panel clears what another panel on the same store shows", async () => {
  const one = setup([]);
  const other = setup([{ text: ["Other."] }], configured, one.store);
  await flush();
  await other.chat.ask("What is it?");
  other.paint.paint();
  applyWrites();
  expect(other.chat.state.messages).toHaveLength(2);
  await one.chat.clearAll();
  await vi.waitFor(() => {
    applyWrites();
    expect(other.chat.state.messages).toEqual([]);
  });
});

test("a question and answer made in the same millisecond reopen in order and pair up for a follow-up", async () => {
  // A frozen clock, and ids that count down so each answer's id sorts before its question's.
  let next = 999;
  const overrides = { now: () => 1000, newId: () => `id-${next--}` };
  const first = setup([{ text: ["First."] }], configured, undefined, undefined, overrides);
  await flush();
  await first.chat.ask("What is first?");
  first.paint.paint();
  await vi.waitFor(async () => expect(await saved(dbName())).toHaveLength(2));
  for (const dispose of disposers.splice(0)) dispose();
  const again = setup([{ text: ["Second."] }], configured, first.store, undefined, overrides);
  await vi.waitFor(() => expect(again.chat.state.messages).toHaveLength(2));
  expect(again.chat.state.messages.map((m) => m.kind)).toEqual(["question", "answer"]);
  await again.chat.ask("And then?");
  again.paint.paint();
  expect(again.llm.calls[0]?.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  expect(again.llm.calls[0]?.messages[1]?.content).toBe("First.");
});

test("access revoked while the flows are still loading leaves the empty answer stopped, shown and saved", async () => {
  const loading = gated();
  const { chat, page } = setup([{ text: ["never"] }], configured, undefined, undefined, {
    flows: async () => {
      await loading.gate();
      return { summarize, ask };
    },
  });
  const name = dbName();
  await flush();
  const running = chat.summarize();
  await vi.waitFor(() => {
    applyWrites();
    expect(chat.state.messages).toHaveLength(1);
  });
  page.revoke("https://a.test");
  loading.open();
  await running;
  applyWrites();
  expect(chat.state.messages.map((m) => [m.text, m.status])).toEqual([["", "stopped"]]);
  expect(chat.state.streaming).toBeNull();
  // The raw record, not ChatStore.open, which would turn streaming into stopped anyway.
  await vi.waitFor(async () =>
    expect(await saved(name)).toEqual([["assistant", "", "stopped", null]]),
  );
});
