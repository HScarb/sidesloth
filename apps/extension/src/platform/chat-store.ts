import type { ChatMessage } from "@sidesloth/core";
import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import * as z from "zod/mini";
import { messageSchema } from "./chat-schema";

export const DB_NAME = "sidesloth";
export const DB_VERSION = 2;
export const MAX_CONVERSATIONS = 300;

const rowSchema = z.object({
  id: z.string().check(z.minLength(1)),
  updatedAt: z.int().check(z.nonnegative()),
  status: z.enum(["", "running", "waiting", "interrupted"]),
  title: z.string(),
  host: z.string(),
});
const headerSchema = z.object({
  ...rowSchema.shape,
  version: z.literal(DB_VERSION),
  createdAt: z.int().check(z.nonnegative()),
});
const messagesSchema = z.array(messageSchema);

export type Conversation = z.infer<typeof headerSchema> & { messages: ChatMessage[] };
export type ConversationRow = Omit<Conversation, "messages" | "version" | "createdAt">;
export type ChatStore = ReturnType<typeof createChatStore>;

interface ChatDB extends DBSchema {
  conversations: {
    key: string;
    value: Conversation;
    indexes: { list: [number, string, string, string] };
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
  if (oldVersion === 1) {
    for (const name of [...db.objectStoreNames]) db.deleteObjectStore(name);
  }
  const store = db.createObjectStore("conversations", { keyPath: "id" });
  store.createIndex("list", ["updatedAt", "status", "title", "host"]);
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
      const tx = (await connect()).transaction("conversations", "readwrite");
      const save = async () => {
        await tx.store.put({ ...header, messages: record.messages });
        const index = tx.store.index("list");
        let extra = (await index.count()) - MAX_CONVERSATIONS;
        if (extra <= 0) return;
        let cursor = await index.openKeyCursor();
        while (cursor && extra > 0) {
          // A key-only cursor cannot delete its current row directly.
          await tx.store.delete(cursor.primaryKey);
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
      await (await connect()).delete("conversations", id);
    },
    async clear() {
      await (await connect()).clear("conversations");
    },
  };
}
