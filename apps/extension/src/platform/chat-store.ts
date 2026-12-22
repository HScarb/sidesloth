import type { ChatMessage } from "@sidesloth/core";
import { type DBSchema, type IDBPDatabase, type IDBPTransaction, openDB } from "idb";
import * as z from "zod/mini";
import { messageSchema } from "./chat-schema";

export const DB_NAME = "sidesloth";
export const DB_VERSION = 3;
/** The format of one conversation record; the database may gain stores without changing it. */
const RECORD_VERSION = 2;
export const MAX_CONVERSATIONS = 300;
export const MAX_STORED_BYTES = 300 * 1024 * 1024;
/** Files are written just before their message; what is younger may still be on its way. */
const ORPHAN_MS = 60 * 60_000;

const rowSchema = z.object({
  id: z.string().check(z.minLength(1)),
  updatedAt: z.int().check(z.nonnegative()),
  status: z.enum(["", "running", "waiting", "interrupted"]),
  title: z.string(),
  host: z.string(),
});
const headerSchema = z.object({
  ...rowSchema.shape,
  version: z.literal(RECORD_VERSION),
  createdAt: z.int().check(z.nonnegative()),
});
const messagesSchema = z.array(messageSchema);

export type Conversation = z.infer<typeof headerSchema> & { messages: ChatMessage[] };
export type ConversationRow = Omit<Conversation, "messages" | "version" | "createdAt">;
export type ChatStore = ReturnType<typeof createChatStore>;

export type StoredFile = {
  id: string;
  conversationId: string;
  createdAt: number;
  bytes: number;
  blob: Blob;
};

interface ChatDB extends DBSchema {
  conversations: {
    key: string;
    value: Conversation;
    indexes: { list: [number, string, string, string] };
  };
  attachments: {
    key: string;
    value: StoredFile;
    // Sizes are read from the index, so adding a file never loads the others.
    indexes: { conversation: string; age: [number, number] };
  };
}

const TRACKING =
  /^(utm_[a-z]+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|yclid|_hsenc|_hsmi|igshid|spm|ref_src)$/i;

/** Compare a citation with the active page, not the identity of a conversation. */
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

function upgrade(db: IDBPDatabase<ChatDB>, oldVersion: number) {
  // The pre-release v1 stores were keyed by URL and are deliberately not migrated.
  if (oldVersion < 2) {
    for (const name of [...db.objectStoreNames]) db.deleteObjectStore(name);
    const store = db.createObjectStore("conversations", { keyPath: "id" });
    store.createIndex("list", ["updatedAt", "status", "title", "host"]);
  }
  if (oldVersion < 3) {
    const store = db.createObjectStore("attachments", { keyPath: "id" });
    store.createIndex("conversation", "conversationId");
    store.createIndex("age", ["createdAt", "bytes"]);
  }
}

const BOTH = ["conversations", "attachments"] as const;
type Both = IDBPTransaction<ChatDB, typeof BOTH, "readwrite">;

async function remove(tx: Both, id: string) {
  await tx.objectStore("conversations").delete(id);
  const files = tx.objectStore("attachments");
  for (const key of await files.index("conversation").getAllKeys(id)) await files.delete(key);
}

export function createChatStore(dbName = DB_NAME) {
  let db: Promise<IDBPDatabase<ChatDB>> | undefined;
  const connect = () => {
    db ??= openDB<ChatDB>(dbName, DB_VERSION, { upgrade });
    return db;
  };

  function get(id: string, limit: number): Promise<(Conversation & { total: number }) | undefined>;
  function get(id: string, limit?: number): Promise<Conversation | undefined>;
  async function get(id: string, limit?: number) {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
      throw new RangeError("Invalid message limit");
    }
    const raw = await (await connect()).get("conversations", id);
    if (raw === undefined) return undefined;
    const header = headerSchema.parse(raw);
    if (!Array.isArray(raw.messages) || raw.messages.length === 0) {
      throw new Error("Invalid conversation messages");
    }
    // Limit validation as well as rendering; the background always reads the full record.
    if (limit === undefined) return { ...header, messages: messagesSchema.parse(raw.messages) };
    const total = raw.messages.length;
    const recent = raw.messages.slice(Math.max(0, total - limit));
    return { ...header, messages: messagesSchema.parse(recent), total };
  }

  return {
    get,
    async put(record: Conversation) {
      if (record.messages.length === 0) return;
      const header = headerSchema.parse(record);
      const tx = (await connect()).transaction(BOTH, "readwrite");
      const save = async () => {
        const store = tx.objectStore("conversations");
        await store.put({ ...header, messages: record.messages });
        const index = store.index("list");
        let extra = (await index.count()) - MAX_CONVERSATIONS;
        if (extra <= 0) return;
        let cursor = await index.openKeyCursor();
        while (cursor && extra > 0) {
          // A key-only cursor cannot delete its current row directly.
          await remove(tx, cursor.primaryKey);
          extra--;
          cursor = await cursor.continue();
        }
      };
      await Promise.all([save(), tx.done]);
    },
    async list(): Promise<ConversationRow[]> {
      const tx = (await connect()).transaction("conversations");
      const rows: ConversationRow[] = [];
      let cursor = await tx.store.index("list").openKeyCursor(null, "prev");
      while (cursor) {
        const [updatedAt, status, title, host] = cursor.key;
        rows.push(rowSchema.parse({ id: cursor.primaryKey, updatedAt, status, title, host }));
        cursor = await cursor.continue();
      }
      return rows;
    },
    async delete(id: string) {
      const tx = (await connect()).transaction(BOTH, "readwrite");
      await Promise.all([remove(tx, id), tx.done]);
    },
    async clear() {
      const tx = (await connect()).transaction(BOTH, "readwrite");
      await Promise.all([...BOTH.map((name) => tx.objectStore(name).clear()), tx.done]);
    },
    /** Stores a message's files, then drops the oldest ones over the total. */
    async addFiles(conversationId: string, files: readonly { id: string; blob: Blob }[]) {
      const tx = (await connect()).transaction("attachments", "readwrite");
      const save = async () => {
        const createdAt = Date.now();
        for (const { id, blob } of files)
          await tx.store.put({ id, conversationId, createdAt, bytes: blob.size, blob });
        let left = MAX_STORED_BYTES;
        let cursor = await tx.store.index("age").openKeyCursor(null, "prev");
        while (cursor) {
          left -= cursor.key[1];
          if (left < 0) await tx.store.delete(cursor.primaryKey);
          cursor = await cursor.continue();
        }
      };
      await Promise.all([save(), tx.done]);
    },
    async file(id: string): Promise<Blob | undefined> {
      return (await (await connect()).get("attachments", id))?.blob;
    },
    async removeFiles(ids: readonly string[]) {
      const tx = (await connect()).transaction("attachments", "readwrite");
      await Promise.all([...ids.map((id) => tx.store.delete(id)), tx.done]);
    },
    /** Files whose message was never saved, such as when the browser quit in between. */
    async sweepFiles() {
      const tx = (await connect()).transaction(BOTH, "readwrite");
      const sweep = async () => {
        const files = tx.objectStore("attachments");
        const young = IDBKeyRange.lowerBound([Date.now() - ORPHAN_MS, 0]);
        const recent = new Set(await files.index("age").getAllKeys(young));
        const saved = new Set(await tx.objectStore("conversations").getAllKeys());
        let cursor = await files.index("conversation").openKeyCursor();
        while (cursor) {
          if (!saved.has(cursor.key) && !recent.has(cursor.primaryKey))
            await files.delete(cursor.primaryKey);
          cursor = await cursor.continue();
        }
      };
      await Promise.all([sweep(), tx.done]);
    },
  };
}
