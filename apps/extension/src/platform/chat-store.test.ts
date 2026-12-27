import "fake-indexeddb/auto";
import { Blob as NodeBlob } from "node:buffer";
import type { ChatMessage } from "@sidesloth/core";
import { openDB } from "idb";
import { expect, test, vi } from "vitest";
import type { Recording } from "../recording/archive";
import { messageSchema, partSchema, turnSchema } from "./chat-schema";
import {
  type Conversation,
  conversationKey,
  createChatStore,
  DB_NAME,
  MAX_CONVERSATIONS,
  MAX_STORED_BYTES,
} from "./chat-store";

let n = 0;
// The DOM environment's own Blob does not survive the structured clone into the database.
const blobOf = (text: string) => new NodeBlob([text]) as unknown as Blob;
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

test("opening a v1 database replaces both old stores with the current ones", async () => {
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
    expect(upgraded.version).toBe(4);
    expect(upgraded.objectStoreNames.contains("messages")).toBe(false);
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

test("opening a v2 database keeps every conversation", async () => {
  const name = freshName();
  const old = await openDB(name, 2, {
    upgrade(db) {
      const conversations = db.createObjectStore("conversations", { keyPath: "id" });
      conversations.createIndex("list", ["updatedAt", "status", "title", "host"]);
    },
  });
  await old.put("conversations", conversation());
  await old.put("conversations", conversation({ id: "d", updatedAt: 3 }));
  old.close();
  const store = createChatStore(name);
  expect((await store.list()).map(({ id }) => id)).toEqual(["d", "c"]);
  expect(await store.get("c")).toEqual(conversation());
  await store.addFiles("c", [{ id: "f", blob: blobOf("x") }]);
  expect(await (await store.file("f"))?.text()).toBe("x");
});

function recording(id = "r", createdAt = 1): Recording {
  return {
    id,
    createdAt,
    origin: "https://a.test",
    fields: ["query"],
    reason: "stopped",
    rows: [
      { phase: "operation", method: "GET", path: "/api", at: 0, status: 200, query: { page: 2 } },
    ],
  };
}

test("upgrading a populated v3 database keeps v2 chats, the history index and attached bytes", async () => {
  const name = freshName();
  const old = await openDB(name, 3, {
    upgrade(db) {
      const chats = db.createObjectStore("conversations", { keyPath: "id" });
      chats.createIndex("list", ["updatedAt", "status", "title", "host"]);
      const files = db.createObjectStore("attachments", { keyPath: "id" });
      files.createIndex("conversation", "conversationId");
      files.createIndex("age", ["createdAt", "bytes"]);
    },
  });
  const chat = conversation();
  await old.put("conversations", chat);
  await old.put("attachments", {
    id: "f",
    conversationId: "c",
    createdAt: 1,
    bytes: 1,
    blob: blobOf("x"),
  });
  old.close();
  const store = createChatStore(name);
  expect(await store.get("c")).toEqual(chat);
  expect(await store.list()).toMatchObject([{ id: "c", title: chat.title }]);
  expect(await (await store.file("f"))?.text()).toBe("x");
  const upgraded = await openDB(name);
  try {
    expect(upgraded.version).toBe(4);
    expect(await upgraded.get("conversations", "c")).toEqual(chat);
  } finally {
    upgraded.close();
  }
  await store.saveRecording(recording());
  expect(await store.recording("r")).toEqual(recording());
  await store.delete("c");
  expect(await store.file("f")).toBeUndefined();
});

test("recordings paginate by completion using only index keys, without making an empty chat", async () => {
  const store = createChatStore(freshName());
  await store.saveRecording({ ...recording(), conversationId: "unsent" });
  expect(await store.list()).toEqual([]);
  expect(await store.recording("r")).toEqual(recording());
  expect(await store.conversationRecordings("")).toEqual([]);
  await store.put(conversation());
  await store.saveRecording({ ...recording("new", 3), conversationId: "c" });
  await store.saveRecording(recording("middle", 2));
  const reads = [
    vi.spyOn(IDBObjectStore.prototype, "get"),
    vi.spyOn(IDBObjectStore.prototype, "getAll"),
    vi.spyOn(IDBObjectStore.prototype, "openCursor"),
    vi.spyOn(IDBIndex.prototype, "openCursor"),
    vi.spyOn(IDBIndex.prototype, "getAll"),
  ];
  try {
    expect(await store.recordings(1)).toEqual([
      { ...recording("new", 3), rows: undefined, count: 1, conversationId: "c" },
    ]);
    expect((await store.recordings(2, 1)).map((r) => r.id)).toEqual(["middle", "r"]);
    expect(await store.recordings(2, 3)).toEqual([]);
    expect(await store.recordings(0)).toEqual([]);
    await expect(store.recordings(-1)).rejects.toThrow();
    await expect(store.recordings(1, 0.5)).rejects.toThrow();
    for (const read of reads) expect(read).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

test("chat deletion, capacity eviction and clear unlink sources without touching request data", async () => {
  const store = createChatStore(freshName());
  for (const id of ["old", "gone", "kept"]) {
    await store.put(conversation({ id, updatedAt: id === "old" ? 1 : 2 }));
    await store.saveRecording({ ...recording(id), conversationId: id });
  }
  await store.delete("gone");
  expect(await store.recording("gone")).toEqual(recording("gone"));
  for (let i = 0; i < MAX_CONVERSATIONS - 1; i++)
    await store.put(conversation({ id: `n${i}`, updatedAt: i + 10 }));
  expect(await store.recording("old")).toEqual(recording("old"));
  expect((await store.recording("kept"))?.conversationId).toBe("kept");
  await store.clear();
  expect(await store.recording("kept")).toEqual(recording("kept"));
  expect((await store.recordings(3)).map((r) => r.conversationId)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
});

test("references track the current user parts and agent answers, separate from the source", async () => {
  const store = createChatStore(freshName());
  await store.put(conversation());
  await store.saveRecording({ ...recording(), conversationId: "c" });
  expect(await store.recordingConversations("r")).toEqual([]);
  expect(await store.conversationRecordings("c")).toEqual(["r"]);
  const ref: ChatMessage = {
    ...question,
    parts: [
      { type: "text", text: "why?" },
      { type: "data-recording", data: { id: "r" } },
    ],
  };
  const agent: ChatMessage = {
    ...answer,
    metadata: { ...answer.metadata, mode: "agent", recordingId: "r" },
  };
  const bad = { ...agent, metadata: { ...agent.metadata, recordingId: "https://a.test/?secret" } };
  await expect(store.put(conversation({ id: "bad", messages: [bad] }))).rejects.toThrow();
  expect(await store.get("bad")).toBeUndefined();
  const chat = conversation({ id: "user", messages: [ref, { ...ref, id: "second" }] });
  await store.put(chat);
  await store.put(conversation({ id: "agent", messages: [agent] }));
  expect((await store.recordingConversations("r")).sort()).toEqual(["agent", "user"]);
  expect(await store.conversationRecordings("user")).toEqual(["r"]);
  await store.put(conversation({ id: "agent" }));
  expect(await store.recordingConversations("r")).toEqual(["user"]);
  await store.delete("c");
  expect(await store.recordingConversations("r")).toEqual(["user"]);
  await store.deleteRecording("r");
  expect(await store.recordingConversations("r")).toEqual([]);
  expect(await store.conversationRecordings("user")).toEqual([]);
  expect(await store.get("user")).toEqual(chat);
});

test("v4 keeps legacy rows and charges raw UTF-8 bytes when evicting the oldest completion over 100 MiB", async () => {
  const name = freshName();
  const store = createChatStore(name);
  await store.saveRecording(recording("second", 2));
  await store.saveRecording(recording("first", 1));
  const next: Recording = {
    ...recording("new", 21),
    fields: ["body"],
    rows: [
      {
        format: 2,
        phase: "operation",
        method: "POST",
        path: "/data",
        at: 0,
        status: 200,
        body: "山川",
      },
    ],
  };
  const bytes = new TextEncoder().encode(JSON.stringify(next)).length;
  const db = await openDB(name);
  try {
    expect(db.version).toBe(4);
    // Model the index with one byte less free than the incoming recording needs.
    const header = await db.get("recordings", "second");
    const size = 5 * 1024 * 1024;
    await db.put("recordings", { ...header, id: "first", createdAt: 1, bytes: size - bytes + 1 });
    await db.put("recordings", { ...header, bytes: size });
    for (let i = 3; i <= 20; i++)
      await db.put("recordings", { ...header, id: `r${i}`, createdAt: i, bytes: size });
    expect(await store.recording("first")).toEqual(recording("first", 1));
    await store.saveRecording(next);
    expect((await db.get("recordings", "new")).bytes).toBe(bytes);
    expect(await store.recording("first")).toBeUndefined();
    expect(await db.getAllKeys("recordingRows")).toEqual(["new", "second"]);
    expect(await store.recording("second")).toEqual(recording("second", 2));
    expect(await store.recording("new")).toStrictEqual(next);
  } finally {
    db.close();
  }
});

test("a clear or deletion queued behind an unfinished save cannot be undone by that save", async () => {
  const store = createChatStore(freshName());
  await store.put(conversation());
  await store.addFiles("c", [{ id: "f", blob: blobOf("x") }]);
  await Promise.all([
    store.saveRecording({ ...recording(), conversationId: "c" }),
    store.clearRecordings(),
  ]);
  expect(await store.recording("r")).toBeUndefined();
  expect(await store.get("c")).toEqual(conversation());
  expect(await (await store.file("f"))?.text()).toBe("x");
  await Promise.all([store.saveRecording(recording("other")), store.deleteRecording("other")]);
  expect(await store.recordings(1)).toEqual([]);
});

test("recordings reject unexpected or unselected data before saving and after reading", async () => {
  const name = freshName();
  const store = createChatStore(name);
  const record = recording();
  await expect(store.saveRecording({ ...record, fields: [] })).rejects.toThrow();
  expect(await store.recordings(1)).toEqual([]);
  await store.saveRecording(record);
  const db = await openDB(name);
  try {
    await db.put("recordingRows", [{ ...record.rows[0], cookie: "forbidden" }], "r");
    expect(await store.recordingRow("r")).toEqual((await store.recordings(1))[0]);
    await expect(store.recording("r")).rejects.toThrow();
    const header = await db.get("recordings", "r");
    await db.put("recordings", { ...header, origin: "https://a.test/?secret" });
    await expect(store.recordings(1)).rejects.toThrow();
  } finally {
    db.close();
  }
});

test("files go with their conversation: deleted, pushed out by newer ones, or all cleared", async () => {
  const store = createChatStore(freshName());
  const add = (id: string, conversationId: string) =>
    store.addFiles(conversationId, [{ id, blob: blobOf(id) }]);
  await store.put(conversation({ id: "old" }));
  await store.put(conversation({ id: "gone", updatedAt: 3 }));
  await Promise.all([add("1", "old"), add("2", "gone"), add("3", "gone"), add("4", "new")]);
  await store.delete("gone");
  expect(await store.file("2")).toBeUndefined();
  expect(await store.file("3")).toBeUndefined();
  expect(await store.file("1")).toBeDefined();
  for (let i = 0; i < MAX_CONVERSATIONS; i++)
    await store.put(conversation({ id: `n${i}`, updatedAt: i + 10 }));
  expect(await store.get("old")).toBeUndefined();
  expect(await store.file("1")).toBeUndefined();
  expect(await store.file("4")).toBeDefined();
  await store.removeFiles(["4"]);
  expect(await store.file("4")).toBeUndefined();
  await add("5", "n1");
  await store.clear();
  expect(await store.file("5")).toBeUndefined();
});

test("Markdown originals share the file budget but cannot be replaced or removed by upload retries", async () => {
  const name = freshName();
  const store = createChatStore(name);
  await store.addFiles("c", []);
  const db = await openDB(name);
  await db.put("attachments", {
    id: "old",
    conversationId: "c",
    createdAt: 1,
    bytes: MAX_STORED_BYTES,
    blob: blobOf("old"),
  });
  db.close();
  const original = { id: "doc", blob: blobOf("secret"), signal: new AbortController().signal };
  await store.put(conversation(), original);
  expect(await store.file("old")).toBeUndefined();
  await expect(store.addFiles("c", [{ id: "doc", blob: blobOf("copy") }])).rejects.toThrow();
  await store.removeFiles(["doc"]);
  expect(await store.file("doc", { conversationId: "other", kind: "markdown" })).toBeUndefined();
  expect(await store.file("doc", { conversationId: "c", kind: "upload" })).toBeUndefined();
  expect(await (await store.file("doc", { conversationId: "c", kind: "markdown" }))?.text()).toBe(
    "secret",
  );
});

test("a Markdown result evicted on arrival is not published, even if the clock moved back", async () => {
  const name = freshName();
  const store = createChatStore(name);
  await store.put(conversation());
  const db = await openDB(name);
  await db.put("attachments", {
    id: "future",
    conversationId: "c",
    createdAt: Number.MAX_SAFE_INTEGER,
    bytes: MAX_STORED_BYTES,
    blob: blobOf("old"),
  });
  db.close();
  const original = { id: "new", blob: blobOf("secret"), signal: new AbortController().signal };
  await expect(store.put(conversation({ title: "new" }), original)).rejects.toThrow();
  expect(await store.file("new")).toBeUndefined();
  expect((await store.get("c"))?.title).toBe(conversation().title);
});

test("a failed conversation write rolls back the new Markdown file", async () => {
  const store = createChatStore(freshName());
  await store.put(conversation());
  const broken = { ...answer, uncloneable: () => undefined };
  const original = { id: "new", blob: blobOf("secret"), signal: new AbortController().signal };
  await expect(store.put(conversation({ messages: [broken] }), original)).rejects.toThrow();
  expect(await store.file("new")).toBeUndefined();
  expect(await store.get("c")).toEqual(conversation());
});

test("a sweep drops hour-old files without a conversation, never those of a message on its way", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const store = createChatStore(freshName());
    await store.put(conversation());
    vi.setSystemTime(1_000_000);
    await store.addFiles("c", [{ id: "saved", blob: blobOf("1") }]);
    await store.addFiles("lost", [{ id: "orphan", blob: blobOf("2") }]);
    vi.setSystemTime(1_000_000 + 61 * 60_000);
    await store.addFiles("sending", [{ id: "recent", blob: blobOf("3") }]);
    await store.sweepFiles();
    expect(await store.file("saved")).toBeDefined();
    expect(await store.file("orphan")).toBeUndefined();
    expect(await store.file("recent")).toBeDefined();
  } finally {
    vi.useRealTimers();
  }
});

test("over 300 MB in all, the oldest files go first", async () => {
  const name = freshName();
  const store = createChatStore(name);
  await store.addFiles("c", []);
  const db = await openDB(name);
  const row = { conversationId: "c", blob: blobOf("x") };
  for (const [createdAt, id] of ["first", "second"].entries())
    await db.put("attachments", { ...row, id, createdAt, bytes: MAX_STORED_BYTES / 2 });
  db.close();
  await store.addFiles("c", [{ id: "new", blob: blobOf("y") }]);
  expect(await store.file("first")).toBeUndefined();
  expect(await store.file("second")).toBeDefined();
  expect(await store.file("new")).toBeDefined();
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

test("a question takes five files; images and PDFs share 10 MB, text files have no size limit", () => {
  const send = (files: object[]) => {
    const parts = files.map((over, i) => ({
      type: "data-file",
      data: {
        id: `f${i}`,
        kind: "image",
        name: "a.png",
        mediaType: "image/png",
        bytes: 1,
        ...over,
      },
    }));
    return messageSchema.safeParse({ ...question, parts: [question.parts[0], ...parts] }).success;
  };
  const MB = 1024 * 1024;
  expect(send(Array(5).fill({}))).toBe(true);
  expect(send(Array(6).fill({}))).toBe(false);
  expect(send([{ bytes: 5 * MB }, { kind: "pdf", bytes: 5 * MB }])).toBe(true);
  expect(send([{ bytes: 5 * MB }, { kind: "pdf", bytes: 5 * MB + 1 }])).toBe(false);
  expect(send([{ kind: "text", mediaType: "text/csv", bytes: 50 * MB, kept: 1 }])).toBe(true);
  expect(send([{ id: "same" }, { id: "same" }])).toBe(false);
  expect(send([{ mediaType: "nonsense" }])).toBe(false);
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

test("what the page tools remember and what is being asked survive storage; half an answer to it does not", () => {
  const page = { tabId: 4, url: "https://hr.test/new", title: "HR" };
  const action = {
    do: "click",
    kind: "submit",
    mine: null,
    role: "button",
    name: "Submit",
    row: "",
    to: "https://hr.test/save",
    fields: [["Phone", "139"]],
    text: "",
  };
  const kept = [
    {
      type: "data-context",
      data: {
        docs: [{ ...page, letter: "a", documentId: "d" }],
        sites: ["https://crm.test"],
        opened: [9],
      },
    },
    {
      type: "data-act",
      data: {
        toolCallId: "t",
        total: 2,
        started: true,
        steps: [
          { do: "fill", ref: "a1", name: "Phone", value: "139", status: "done", confirmed: true },
        ],
        changes: ["+ x"],
      },
    },
    { type: "data-approval", data: { ...page, toolCallId: "t", reason: "write", action } },
    {
      type: "data-approval",
      data: { ...page, toolCallId: "t", reason: "site", sites: ["https://crm.test"] },
    },
    {
      type: "data-approval",
      data: { ...page, tabId: 0, toolCallId: "t", reason: "url", to: "https://x.test/?q=1" },
    },
    {
      type: "tool-act",
      toolCallId: "t",
      state: "input-available",
      input: { steps: [{ do: "click", ref: "a2" }] },
    },
    { type: "tool-open_page", toolCallId: "t", state: "input-available", input: { to: "back" } },
    { type: "tool-snapshot", toolCallId: "t", state: "output-available", input: {}, output: "x" },
  ];
  for (const part of kept) expect(partSchema.parse(part)).toEqual(part);
  for (const broken of [
    { type: "data-approval", data: { ...page, toolCallId: "t", reason: "write" } },
    {
      type: "data-approval",
      data: { ...page, toolCallId: "t", reason: "write", action: { ...action, mine: "anything" } },
    },
    { type: "tool-act", toolCallId: "t", state: "input-available", input: { steps: [] } },
    {
      type: "tool-act",
      toolCallId: "t",
      state: "input-available",
      input: { steps: [{ do: "click", ref: "[a2]" }] },
    },
  ])
    expect(partSchema.safeParse(broken).success).toBe(false);
});
