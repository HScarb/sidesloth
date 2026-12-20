// Conversations and messages in IndexedDB (idb), one conversation per
// normalized page URL. Messages are replaced whole by id, last write wins,
// so two panels on the same page need no lock. Reads are validated; a record
// that fails validation is skipped rather than shown half-parsed.
import type { Citation } from "@sidesloth/core";
import type { CallRecord } from "@sidesloth/llm";
import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import * as z from "zod/mini";
import type { Message } from "../chat/types";

export type Conversation = {
  id: string;
  key: string;
  url: string;
  title: string;
  updatedAt: number;
};

export type ChatStore = {
  /** Opens (or creates) the page's conversation; messages left streaming become stopped. */
  open(url: string, title: string): Promise<{ conversation: Conversation; messages: Message[] }>;
  /** Inserts or replaces a message by id. */
  put(message: Message): Promise<void>;
  /** Over the limit, deletes the least recently updated conversations and their messages. */
  prune(): Promise<void>;
  /** Deletes every conversation. */
  clear(): Promise<void>;
};

export const DB_NAME = "sidesloth";
export const DB_VERSION = 1;
export const MAX_CONVERSATIONS = 300;

interface ChatDB extends DBSchema {
  conversations: { key: string; value: Conversation; indexes: { updatedAt: number } };
  messages: { key: string; value: Message; indexes: { conversationId: string } };
}

const TRACKING =
  /^(utm_[a-z]+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|yclid|_hsenc|_hsmi|igshid|spm|ref_src)$/i;

/** The page URL without hash or tracking parameters; one conversation per key. */
export function conversationKey(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    for (const name of [...parsed.searchParams.keys()]) {
      if (TRACKING.test(name)) parsed.searchParams.delete(name);
    }
    parsed.searchParams.sort();
    return parsed.toString();
  } catch {
    return url;
  }
}

const usage = z.object({
  inputTokens: z.nullable(z.number()),
  outputTokens: z.nullable(z.number()),
  cachedInputTokens: z.nullable(z.number()),
});
const callSchema: z.ZodMiniType<CallRecord> = z.object({
  model: z.string(),
  tier: z.enum(["main", "cheap"]),
  outcome: z.enum(["success", "failed", "cancelled"]),
  finish: z.nullable(z.enum(["stop", "length", "other"])),
  usage,
  firstTokenMs: z.nullable(z.number()),
  totalMs: z.number(),
  error: z.nullable(
    z.object({
      kind: z.enum([
        "auth",
        "rate-limit",
        "timeout",
        "context-length",
        "bad-request",
        "server",
        "network",
        "no-permission",
        "unknown",
      ]),
      status: z.nullable(z.number()),
      retryAfterMs: z.nullable(z.number()),
      message: z.string(),
    }),
  ),
});
const citationSchema: z.ZodMiniType<Citation> = z.object({
  label: z.number(),
  url: z.string(),
  snapshotId: z.string(),
  chunkId: z.string(),
  anchor: z.object({ start: z.string(), end: z.string() }),
  excerpt: z.string(),
});
const messageSchema: z.ZodMiniType<Message> = z.object({
  id: z.string(),
  conversationId: z.string(),
  role: z.enum(["user", "assistant"]),
  kind: z.enum(["question", "summary", "answer"]),
  text: z.string(),
  citations: z.array(citationSchema),
  status: z.enum(["streaming", "done", "stopped", "error"]),
  error: z.nullable(
    z.enum([
      "auth",
      "rate-limit",
      "timeout",
      "context-length",
      "bad-request",
      "server",
      "network",
      "no-permission",
      "unknown",
      "no-provider",
      "settings-unreadable",
    ]),
  ),
  calls: z.array(callSchema),
  createdAt: z.number(),
  updatedAt: z.number(),
});

/** Version upgrades: each step brings the database from the version before it. */
function upgrade(db: IDBPDatabase<ChatDB>, oldVersion: number) {
  if (oldVersion < 1) {
    const conversations = db.createObjectStore("conversations", { keyPath: "id" });
    conversations.createIndex("updatedAt", "updatedAt");
    const messages = db.createObjectStore("messages", { keyPath: "id" });
    messages.createIndex("conversationId", "conversationId");
  }
}

export function createChatStore(dbName = DB_NAME): ChatStore {
  let db: Promise<IDBPDatabase<ChatDB>> | null = null;
  const connect = () => {
    db ??= openDB<ChatDB>(dbName, DB_VERSION, { upgrade: (d, old) => upgrade(d, old) });
    return db;
  };

  return {
    async open(url, title) {
      const key = conversationKey(url);
      const tx = (await connect()).transaction(["conversations", "messages"], "readwrite");
      const existing = await tx.objectStore("conversations").get(key);
      const conversation: Conversation = existing
        ? { ...existing, url, title: title || existing.title }
        : { id: key, key, url, title, updatedAt: Date.now() };
      await tx.objectStore("conversations").put(conversation);
      const raw = await tx.objectStore("messages").index("conversationId").getAll(key);
      const messages: Message[] = [];
      for (const record of raw) {
        const parsed = messageSchema.safeParse(record);
        if (!parsed.success) continue;
        const message = parsed.data;
        if (message.status === "streaming") {
          const stopped = { ...message, status: "stopped" as const };
          await tx.objectStore("messages").put(stopped);
          messages.push(stopped);
        } else {
          messages.push(message);
        }
      }
      await tx.done;
      // On equal times a question comes before what answers it, also for records saved earlier.
      const rank = (m: Message) => (m.kind === "question" ? 0 : 1);
      messages.sort((a, b) => a.createdAt - b.createdAt || rank(a) - rank(b));
      return { conversation, messages };
    },
    async put(message) {
      const tx = (await connect()).transaction(["conversations", "messages"], "readwrite");
      await tx.objectStore("messages").put({ ...message });
      const conversation = await tx.objectStore("conversations").get(message.conversationId);
      if (conversation) {
        await tx
          .objectStore("conversations")
          .put({ ...conversation, updatedAt: message.updatedAt });
      }
      await tx.done;
    },
    async prune() {
      const tx = (await connect()).transaction(["conversations", "messages"], "readwrite");
      const conversations = tx.objectStore("conversations");
      let extra = (await conversations.count()) - MAX_CONVERSATIONS;
      let cursor = await conversations.index("updatedAt").openCursor();
      while (cursor && extra > 0) {
        const id = cursor.value.id;
        for (const key of await tx.objectStore("messages").index("conversationId").getAllKeys(id)) {
          await tx.objectStore("messages").delete(key);
        }
        await cursor.delete();
        extra--;
        cursor = await cursor.continue();
      }
      await tx.done;
    },
    async clear() {
      const tx = (await connect()).transaction(["conversations", "messages"], "readwrite");
      await tx.objectStore("conversations").clear();
      await tx.objectStore("messages").clear();
      await tx.done;
    },
  };
}
