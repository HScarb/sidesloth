import "fake-indexeddb/auto";
import { expect, test } from "vitest";
import type { Message } from "../chat/types";
import { conversationKey, createChatStore, DB_NAME, MAX_CONVERSATIONS } from "./chat-store";

let n = 0;
const fresh = () => createChatStore(`${DB_NAME}-test-${++n}`);

function message(over: Partial<Message> & { id: string; conversationId: string }): Message {
  return {
    role: "assistant",
    kind: "answer",
    text: "text",
    citations: [],
    status: "done",
    error: null,
    calls: [],
    createdAt: 1,
    updatedAt: 1,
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

test("a page's messages come back in order; a message is replaced whole by id", async () => {
  const store = fresh();
  const url = "https://a.test/p#x";
  const { conversation, messages } = await store.open(url, "A");
  expect(messages).toEqual([]);
  expect(conversation).toMatchObject({ id: "https://a.test/p", url, title: "A" });
  const id = conversation.id;
  await store.put(message({ id: "m2", conversationId: id, createdAt: 2, text: "second" }));
  await store.put(message({ id: "m1", conversationId: id, createdAt: 1, text: "first" }));
  await store.put(message({ id: "m2", conversationId: id, createdAt: 2, text: "second, edited" }));
  const again = await store.open("https://a.test/p?utm_medium=mail", "A");
  expect(again.messages.map((m) => [m.id, m.text])).toEqual([
    ["m1", "first"],
    ["m2", "second, edited"],
  ]);
});

test("a question and its answer saved in the same millisecond come back question first", async () => {
  const store = fresh();
  const { conversation } = await store.open("https://a.test/", "A");
  const id = conversation.id;
  // The ids sort the other way round, as random UUIDs do about half the time.
  await store.put(message({ id: "z", conversationId: id, role: "user", kind: "question" }));
  await store.put(message({ id: "a", conversationId: id, role: "assistant", kind: "answer" }));
  const { messages } = await store.open("https://a.test/", "A");
  expect(messages.map((m) => [m.id, m.kind])).toEqual([
    ["z", "question"],
    ["a", "answer"],
  ]);
});

test("reopening turns a message left streaming into stopped and keeps its text", async () => {
  const store = fresh();
  const { conversation } = await store.open("https://a.test/", "A");
  await store.put(
    message({ id: "s", conversationId: conversation.id, status: "streaming", text: "partial" }),
  );
  const { messages } = await store.open("https://a.test/", "A");
  expect(messages).toEqual([
    expect.objectContaining({ id: "s", status: "stopped", text: "partial" }),
  ]);
  expect((await store.open("https://a.test/", "A")).messages[0]?.status).toBe("stopped");
});

test("records that fail validation are skipped, not shown half-parsed", async () => {
  const store = fresh();
  const { conversation } = await store.open("https://a.test/", "A");
  await store.put(message({ id: "ok", conversationId: conversation.id }));
  await store.put({
    ...message({ id: "bad", conversationId: conversation.id }),
    role: "robot",
  } as never);
  expect((await store.open("https://a.test/", "A")).messages.map((m) => m.id)).toEqual(["ok"]);
});

test("over the limit the least recently updated conversations go, with their messages", async () => {
  const store = fresh();
  for (let i = 0; i < MAX_CONVERSATIONS + 2; i++) {
    const { conversation } = await store.open(`https://site.test/${i}`, `${i}`);
    await store.put(message({ id: `m${i}`, conversationId: conversation.id, updatedAt: 1000 + i }));
  }
  await store.prune();
  expect((await store.open("https://site.test/0", "0")).messages).toEqual([]);
  expect((await store.open("https://site.test/1", "1")).messages).toEqual([]);
  expect((await store.open("https://site.test/2", "2")).messages.map((m) => m.id)).toEqual(["m2"]);
});

test("clear removes every conversation", async () => {
  const store = fresh();
  const { conversation } = await store.open("https://a.test/", "A");
  await store.put(message({ id: "m", conversationId: conversation.id }));
  await store.clear();
  expect((await store.open("https://a.test/", "A")).messages).toEqual([]);
});
