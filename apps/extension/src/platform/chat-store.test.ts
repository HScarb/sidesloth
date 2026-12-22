import "fake-indexeddb/auto";
import type { ChatMessage } from "@sidesloth/core";
import { openDB } from "idb";
import { expect, test, vi } from "vitest";
import { messageSchema, partSchema, turnSchema } from "./chat-schema";
import {
  type Conversation,
  conversationKey,
  createChatStore,
  DB_NAME,
  MAX_CONVERSATIONS,
} from "./chat-store";

let n = 0;
const freshName = () => `${DB_NAME}-test-${++n}`;
const page = { tabId: 4, url: "https://a.test/", title: "A" };
const question: ChatMessage = {
  id: "z",
  role: "user",
  metadata: { mode: "qa", kind: "question", windowId: 1, createdAt: 1 },
  parts: [
    { type: "text", text: "What changed?" },
    { type: "data-page", data: page },
  ],
};
const answer: ChatMessage = {
  id: "a",
  role: "assistant",
  metadata: {
    mode: "qa",
    createdAt: 1,
    updatedAt: 2,
    model: "test",
    calls: [],
    runId: "run",
    turn: { status: "running" },
  },
  parts: [{ type: "text", text: "Partial", state: "streaming" }],
};
function conversation(over: Partial<Conversation> = {}): Conversation {
  return {
    version: 2,
    id: "c",
    title: "What changed?",
    host: "a.test",
    status: "running",
    createdAt: 1,
    updatedAt: 2,
    messages: [question, answer],
    ...over,
  };
}

test("conversation keys drop the hash and tracking parameters and keep the rest in order", () => {
  expect(conversationKey("https://a.test/p?b=2&utm_source=x&a=1&fbclid=y#top")).toBe(
    "https://a.test/p?a=1&b=2",
  );
  expect(conversationKey("https://a.test/p?gclid=1")).toBe("https://a.test/p");
  expect(conversationKey("https://a.test/#/route")).toBe("https://a.test/");
  expect(conversationKey("not a url")).toBe("not a url");
});

test("opening a v1 database replaces both old stores with the v2 conversation store", async () => {
  const name = freshName();
  const old = await openDB(name, 1, {
    upgrade(db) {
      const conversations = db.createObjectStore("conversations", { keyPath: "id" });
      conversations.createIndex("updatedAt", "updatedAt");
      const messages = db.createObjectStore("messages", { keyPath: "id" });
      messages.createIndex("conversationId", "conversationId");
    },
  });
  await old.put("conversations", { id: page.url, updatedAt: 1 });
  await old.put("messages", { id: "m", conversationId: page.url });
  old.close();

  const store = createChatStore(name);
  await store.put(conversation());
  const upgraded = await openDB(name);
  try {
    expect(upgraded.version).toBe(2);
    expect([...upgraded.objectStoreNames]).toEqual(["conversations"]);
    expect(await upgraded.getAllKeys("conversations")).toEqual(["c"]);
    expect(
      await upgraded.getAllKeysFromIndex("conversations", "list", [
        2,
        "running",
        "What changed?",
        "a.test",
      ]),
    ).toEqual(["c"]);
  } finally {
    upgraded.close();
  }
});

test("whole records preserve same-millisecond order and running state across readers", async () => {
  const name = freshName();
  const writer = createChatStore(name);
  const reader = createChatStore(name);
  expect(await reader.get("c")).toBeUndefined();
  expect(await reader.list()).toEqual([]);
  await writer.put(conversation());
  expect(await reader.get("c")).toEqual(conversation());
  expect(await reader.get("c", 0)).toEqual({ ...conversation(), messages: [], total: 2 });
  expect(await reader.get("c", 50)).toEqual({ ...conversation(), total: 2 });
  for (const limit of [-1, 0.5, Number.NaN]) await expect(reader.get("c", limit)).rejects.toThrow();
  const replacement = conversation({ status: "", messages: [question], updatedAt: 3 });
  await writer.put(replacement);
  expect(await reader.get("c")).toEqual(replacement);
});

test("history reads only index keys, newest first, even for rows without a host or status", async () => {
  const store = createChatStore(freshName());
  await store.put(conversation());
  await store.put(conversation({ id: "d", updatedAt: 3, host: "", status: "", title: "" }));
  const keys = vi.spyOn(IDBIndex.prototype, "openKeyCursor");
  const reads = [
    vi.spyOn(IDBObjectStore.prototype, "get"),
    vi.spyOn(IDBObjectStore.prototype, "getAll"),
    vi.spyOn(IDBIndex.prototype, "openCursor"),
    vi.spyOn(IDBIndex.prototype, "getAll"),
  ];
  try {
    expect(await store.list()).toEqual([
      { id: "d", updatedAt: 3, host: "", status: "", title: "" },
      { id: "c", updatedAt: 2, host: "a.test", status: "running", title: "What changed?" },
    ]);
    expect(keys).toHaveBeenCalledOnce();
    for (const read of reads) expect(read).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

test("validate only the requested tail, but never return part of an invalid selection", async () => {
  const name = freshName();
  const store = createChatStore(name);
  await store.put(conversation());
  const db = await openDB(name);
  const recent = Array.from({ length: 50 }, (_, i) => ({ ...question, id: String(i) }));
  try {
    await db.put("conversations", {
      ...conversation(),
      messages: [{ ...answer, role: "system" }, ...recent],
    });
    expect(await store.get("c", 50)).toEqual({ ...conversation(), messages: recent, total: 51 });
    await expect(store.get("c", 51)).rejects.toThrow();
    await expect(store.get("c")).rejects.toThrow();
    for (const invalid of [
      { messages: "wrong" },
      { messages: [] },
      { version: 1 },
      { status: "done" },
      { updatedAt: -1 },
    ]) {
      await db.put("conversations", { ...conversation(), ...invalid });
      await expect(store.get("c", 50)).rejects.toThrow();
    }
    await expect(store.list()).rejects.toThrow();
  } finally {
    db.close();
  }
});

test("only nonempty conversations count toward the limit; updates protect an older chat", async () => {
  const store = createChatStore(freshName());
  for (let i = 0; i < MAX_CONVERSATIONS; i++) {
    await store.put(conversation({ id: String(i), updatedAt: i + 1 }));
  }
  await store.put(conversation({ id: "empty", messages: [] }));
  expect(await store.get("empty")).toBeUndefined();
  expect(await store.get("0")).toBeDefined();
  await store.put(conversation({ id: "0", updatedAt: 1000 }));
  await Promise.all([
    store.put(conversation({ id: "new", updatedAt: 1001 })),
    store.put(conversation({ id: "newer", updatedAt: 1002 })),
  ]);
  expect(await store.get("0")).toBeDefined();
  expect(await store.get("1")).toBeUndefined();
  expect(await store.get("2")).toBeUndefined();
  expect(await store.list()).toHaveLength(300);
});

test("delete removes only the requested conversation; clear removes all", async () => {
  const store = createChatStore(freshName());
  await store.put(conversation());
  await store.put(conversation({ id: "other" }));
  await store.delete("c");
  expect(await store.get("c")).toBeUndefined();
  expect(await store.get("other")).toBeDefined();
  await store.clear();
  expect(await store.list()).toEqual([]);
  expect(await store.get("other")).toBeUndefined();
});

test("old records and five-page questions round trip, summaries require exactly one page", () => {
  expect(messageSchema.parse(question)).toEqual(question);
  const parts = [
    question.parts[0],
    ...Array.from({ length: 5 }, (_, tabId) => ({
      type: "data-page",
      data: { ...page, tabId },
    })),
  ];
  expect(messageSchema.parse({ ...question, parts }).parts).toEqual(parts);
  expect(
    messageSchema.safeParse({ ...question, parts: [...parts, question.parts[1]] }).success,
  ).toBe(false);
  expect(
    messageSchema.safeParse({
      ...question,
      parts,
      metadata: { ...question.metadata, kind: "summary" },
    }).success,
  ).toBe(false);
  const turn = { status: "done", skippedPages: [{ tabId: 2, title: "B", error: "changed" }] };
  expect(turnSchema.parse(turn)).toEqual(turn);
});

test("a question takes ten excerpts of 6,000 characters in all; a summary takes none", () => {
  const send = (sizes: number[], change: object = {}) => {
    const excerpts = sizes.map((size, i) => ({
      type: "data-excerpt",
      data: { ...page, n: i + 1, text: "x".repeat(size), documentId: null, ...change },
    }));
    return messageSchema.safeParse({ ...question, parts: [question.parts[0], ...excerpts] });
  };
  expect(send(Array(10).fill(600)).data?.parts).toHaveLength(11);
  expect(send([5999, 1], { documentId: "doc" }).success).toBe(true);
  expect(send(Array(11).fill(1)).success).toBe(false);
  expect(send([6000, 1]).success).toBe(false);
  expect(send([0]).success).toBe(false);
  expect(send([1, 1], { n: 1 }).success).toBe(false);
  const summary = {
    ...question,
    metadata: { ...question.metadata, kind: "summary" },
    parts: [question.parts[0], ...(send([1]).data?.parts.slice(1) ?? [])],
  };
  expect(messageSchema.safeParse(summary).success).toBe(false);
});

test("the message boundary checks roles, metadata, and which parts a user can send", () => {
  for (const invalid of [
    { ...question, metadata: answer.metadata },
    { ...question, metadata: { ...question.metadata, kind: "summary", mode: "agent" } },
    {
      ...question,
      metadata: { ...question.metadata, kind: "summary" },
      parts: [question.parts[0]],
    },
    {
      ...question,
      parts: [question.parts[0], { type: "data-page", data: { ...page, url: "bad" } }],
    },
    { ...answer, metadata: question.metadata },
    { ...answer, metadata: { ...answer.metadata, runId: "" } },
    { ...question, metadata: { ...question.metadata, windowId: 1.5 } },
    { ...question, parts: [] },
    { ...question, parts: [...question.parts, { type: "text", text: "more" }] },
    {
      ...question,
      parts: [
        { type: "text", text: "ask" },
        { type: "data-sources", data: [] },
      ],
    },
    { ...answer, parts: [{ type: "data-page", data: page }] },
    { ...answer, parts: [{ type: "file", url: page.url }] },
  ])
    expect(messageSchema.safeParse(invalid).success).toBe(false);
  expect(messageSchema.parse({ ...answer, parts: [] }).parts).toEqual([]);
  expect(turnSchema.safeParse({ status: "failed" }).success).toBe(false);
  expect(
    turnSchema.safeParse({ status: "failed", kind: "error", error: { kind: "bad" } }).success,
  ).toBe(false);
});

test("tools, approvals, sources and calls survive a validated round trip", async () => {
  const source = {
    ...page,
    label: 1,
    documentId: "doc",
    snapshotId: "s",
    chunkId: "c",
    anchor: { start: "first", end: "last" },
    excerpt: "first to last",
  };
  const agent: ChatMessage = {
    id: "agent",
    role: "assistant",
    metadata: {
      mode: "agent",
      model: "test",
      runId: "run2",
      createdAt: 1,
      updatedAt: 3,
      turn: { status: "waiting" },
      source: { provider: "p", model: "test", protocol: "anthropic" },
      calls: [
        {
          // Saved before there was a single model: still readable.
          model: "test",
          tier: "main",
          outcome: "success",
          finish: "tool-calls",
          firstTokenMs: null,
          totalMs: 2,
          usage: { inputTokens: 1, outputTokens: 2, cachedInputTokens: null },
          error: null,
        },
        {
          model: "Provider / test",
          outcome: "success",
          finish: "tool-calls",
          firstTokenMs: null,
          totalMs: 2,
          usage: { inputTokens: 1, outputTokens: 2, cachedInputTokens: null },
          error: null,
        },
      ],
    },
    parts: [
      { type: "step-start" },
      {
        type: "reasoning",
        text: "Check the tabs.",
        state: "done",
        providerMetadata: { anthropic: { signature: "sig" } },
      },
      {
        type: "tool-list_tabs",
        toolCallId: "t",
        state: "output-available",
        input: {},
        output: "tabs",
        callProviderMetadata: { google: { thoughtSignature: "ts" } },
      },
      { type: "text", text: "Done.", providerMetadata: { openai: { itemId: "msg_1" } } },
      { type: "data-tabs", data: [{ ...page, loaded: true, access: "needs-grant" }] },
      {
        type: "tool-read_tab",
        toolCallId: "r",
        state: "approval-requested",
        input: { tabId: 4 },
        approval: { id: "grant" },
      },
      { type: "data-approval", data: { ...page, toolCallId: "r", reason: "grant" } },
      { type: "data-sources", data: [source] },
    ],
  };
  const store = createChatStore(freshName());
  const record = conversation({ messages: [question, agent], status: "waiting" });
  await store.put(record);
  expect(await store.get("c")).toEqual(record);
  expect(
    partSchema.safeParse({ type: "data-sources", data: [{ ...source, label: 0 }] }).success,
  ).toBe(false);
});

test("unfinished and rejected SDK arguments can be displayed but not resumed as a complete call", () => {
  const call = { type: "tool-read_tab", toolCallId: "t" };
  for (const input of [{ query: "" }, { tabId: 0 }, { tabId: 1, query: "" }, { tabId: "bad" }]) {
    const pending = { ...call, state: "input-streaming", input };
    const failed = { ...call, state: "output-error", input, errorText: "Invalid input" };
    expect(partSchema.parse(pending)).toEqual(pending);
    expect(partSchema.parse(failed)).toEqual(failed);
    expect(partSchema.safeParse({ ...call, state: "input-available", input }).success).toBe(false);
  }
  expect(
    partSchema.safeParse({ ...call, state: "output-error", errorText: "Invalid input" }).success,
  ).toBe(true);
});

test("tool states require matching input, approval and bounded output", () => {
  const tool = { type: "tool-read_tab", toolCallId: "t", input: { tabId: 4, query: "q", part: 1 } };
  const output = { ...tool, state: "output-available", output: "a".repeat(16_000) };
  expect(partSchema.parse(output)).toEqual(output);
  for (const invalid of [
    { ...output, output: `${output.output}b` },
    { ...output, input: { tabId: "4" } },
    { ...output, type: "tool-other" },
    { ...tool, state: "output-available" },
    { ...tool, state: "approval-requested" },
    { ...tool, state: "approval-responded", approval: { id: "approval" } },
    { ...tool, state: "output-denied", approval: { id: "approval", approved: true } },
    { ...tool, state: "output-error" },
  ])
    expect(partSchema.safeParse(invalid).success).toBe(false);
});
