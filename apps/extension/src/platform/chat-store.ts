import type { ChatMessage } from "@sidesloth/core";
import { type DBSchema, type IDBPDatabase, type IDBPTransaction, openDB } from "idb";
import * as z from "zod/mini";
import {
  parseRecording,
  parseRecordingIds,
  parseRecordingRow,
  parseRecordingWithSize,
  type Recording,
  type RecordingRow,
} from "../recording/archive";
import { messageSchema } from "./chat-schema";

export const DB_NAME = "sidesloth";
export const DB_VERSION = 4;
const RECORDING_BYTES = 100 * 1024 * 1024;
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
  /** Only originals committed by the worker. Older entries are all uploads. */
  markdown?: true;
};

type MarkdownFile = { id: string; blob: Blob; signal: AbortSignal };

interface ChatDB extends DBSchema {
  recordings: {
    key: string;
    value: RecordingRow & { bytes: number; conversationId: string };
    indexes: {
      list: [number, string, number, string, string, number, string[], string];
      source: string;
    };
  };
  // Source changes never read or rewrite the request timelines.
  recordingRows: { key: string; value: Recording["rows"] };
  // Derived from messages, including references whose recording has been deleted.
  recordingLinks: { key: string; value: string[]; indexes: { recording: string } };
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
  if (oldVersion < 4) {
    const history = db.createObjectStore("recordings", { keyPath: "id" });
    history.createIndex("list", [
      "createdAt",
      "id",
      "bytes",
      "origin",
      "reason",
      "count",
      "fields",
      "conversationId",
    ]);
    history.createIndex("source", "conversationId");
    db.createObjectStore("recordingRows");
    db.createObjectStore("recordingLinks").createIndex("recording", "", { multiEntry: true });
  }
}

const CHATS = ["conversations", "attachments", "recordingLinks"] as const;
const CHAT_WRITE = [...CHATS, "recordings"] as const;
const ARCHIVE = ["recordings", "recordingRows"] as const;
type ChatWrite = IDBPTransaction<ChatDB, typeof CHAT_WRITE, "readwrite">;

async function trimFiles<T extends typeof CHAT_WRITE | ["attachments"]>(
  tx: IDBPTransaction<ChatDB, T, "readwrite">,
  requiredId?: string,
) {
  const files = tx.objectStore("attachments");
  let left = MAX_STORED_BYTES;
  let cursor = await files.index("age").openKeyCursor(null, "prev");
  while (cursor) {
    left -= cursor.key[1];
    if (left < 0) {
      if (cursor.primaryKey === requiredId) throw Error("Markdown exceeded file budget");
      await files.delete(cursor.primaryKey);
    }
    cursor = await cursor.continue();
  }
}

function references(messages: ChatMessage[]) {
  const ids = new Set<string>();
  for (const { role, metadata, parts } of messages) {
    if (role === "user") {
      for (const part of parts) if (part.type === "data-recording") ids.add(part.data.id);
    } else if ("recordingId" in metadata && metadata.recordingId !== undefined) {
      ids.add(metadata.recordingId);
    }
  }
  return ids.size ? parseRecordingIds([...ids]) : [];
}

async function detach(tx: ChatWrite, id?: string) {
  const source = tx.objectStore("recordings").index("source");
  let cursor = await source.openCursor(id ?? IDBKeyRange.lowerBound("", true));
  while (cursor) {
    await cursor.update({ ...cursor.value, conversationId: "" });
    cursor = await cursor.continue();
  }
}

async function remove(tx: ChatWrite, id: string) {
  await tx.objectStore("conversations").delete(id);
  await tx.objectStore("recordingLinks").delete(id);
  await detach(tx, id);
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
    async put(record: Conversation, markdown?: MarkdownFile) {
      if (record.messages.length === 0) return;
      const header = headerSchema.parse(record);
      const ids = references(record.messages);
      const db = await connect();
      markdown?.signal.throwIfAborted();
      const tx = db.transaction(CHAT_WRITE, "readwrite");
      const abort = () => {
        try {
          tx.abort();
        } catch {
          // Already committed or aborted by IndexedDB.
        }
      };
      markdown?.signal.addEventListener("abort", abort);
      const save = async () => {
        const store = tx.objectStore("conversations");
        const links = tx.objectStore("recordingLinks");
        // A restart or a duplicate id must not leave a reference without its original, or vice versa.
        if (markdown) {
          const { id, blob } = markdown;
          await tx.objectStore("attachments").add({
            id,
            blob,
            conversationId: header.id,
            createdAt: Date.now(),
            bytes: blob.size,
            markdown: true,
          });
          await trimFiles(tx, id);
        }
        await Promise.all([
          store.put({ ...header, messages: record.messages }),
          ids.length ? links.put(ids, header.id) : links.delete(header.id),
        ]);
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
      try {
        await Promise.all([save(), tx.done]);
      } catch (error) {
        // A synchronous clone failure does not itself roll back preceding writes.
        abort();
        throw error;
      } finally {
        markdown?.signal.removeEventListener("abort", abort);
      }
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
      const tx = (await connect()).transaction(CHAT_WRITE, "readwrite");
      await Promise.all([remove(tx, id), tx.done]);
    },
    async clear() {
      const tx = (await connect()).transaction(CHAT_WRITE, "readwrite");
      await Promise.all([
        ...CHATS.map((name) => tx.objectStore(name).clear()),
        detach(tx),
        tx.done,
      ]);
    },
    async saveRecording(record: Recording) {
      const { recording, bytes } = parseRecordingWithSize(record);
      const { rows, conversationId, ...header } = recording;
      const tx = (await connect()).transaction([...ARCHIVE, "conversations"] as const, "readwrite");
      const save = async () => {
        const history = tx.objectStore("recordings");
        const details = tx.objectStore("recordingRows");
        const source =
          conversationId && (await tx.objectStore("conversations").getKey(conversationId));
        await Promise.all([
          history.add({ ...header, count: rows.length, bytes, conversationId: source ?? "" }),
          details.add(rows, header.id),
        ]);
        let left = RECORDING_BYTES;
        let cursor = await history.index("list").openKeyCursor(null, "prev");
        while (cursor) {
          left -= cursor.key[2];
          if (left < 0) {
            await history.delete(cursor.primaryKey);
            await details.delete(cursor.primaryKey);
          }
          cursor = await cursor.continue();
        }
      };
      await Promise.all([save(), tx.done]);
    },
    async recording(id: string): Promise<Recording | undefined> {
      const tx = (await connect()).transaction(ARCHIVE);
      const raw = await tx.objectStore("recordings").get(id);
      if (raw === undefined) return undefined;
      const { count, ...header } = parseRecordingRow(raw);
      const rows = await tx.objectStore("recordingRows").get(id);
      if (rows?.length !== count) throw new Error("Incomplete recording");
      return parseRecording({ ...header, rows });
    },
    async recordingRow(id: string): Promise<RecordingRow | undefined> {
      const raw = await (await connect()).get("recordings", id);
      return raw === undefined ? undefined : parseRecordingRow(raw);
    },
    async recordings(limit: number, offset = 0): Promise<RecordingRow[]> {
      if (
        !Number.isSafeInteger(limit) ||
        limit < 0 ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > 0xffffffff
      )
        throw new RangeError("Invalid recording page");
      const page: RecordingRow[] = [];
      if (limit === 0) return page;
      const tx = (await connect()).transaction("recordings");
      let cursor = await tx.store.index("list").openKeyCursor(null, "prev");
      if (cursor && offset) cursor = await cursor.advance(offset);
      while (cursor) {
        const [createdAt, id, bytes, origin, reason, count, fields, conversationId] = cursor.key;
        page.push(
          parseRecordingRow({
            createdAt,
            id,
            bytes,
            origin,
            reason,
            count,
            fields,
            conversationId,
          }),
        );
        if (page.length === limit) break;
        cursor = await cursor.continue();
      }
      return page;
    },
    async deleteRecording(id: string) {
      const tx = (await connect()).transaction(ARCHIVE, "readwrite");
      await Promise.all([...ARCHIVE.map((name) => tx.objectStore(name).delete(id)), tx.done]);
    },
    async clearRecordings() {
      const tx = (await connect()).transaction(ARCHIVE, "readwrite");
      await Promise.all([...ARCHIVE.map((name) => tx.objectStore(name).clear()), tx.done]);
    },
    /** References only. The original source, if any, is on the recording header. */
    async recordingConversations(id: string): Promise<string[]> {
      const tx = (await connect()).transaction(["recordings", "recordingLinks"]);
      if (!(await tx.objectStore("recordings").getKey(id))) return [];
      return parseRecordingIds(
        await tx.objectStore("recordingLinks").index("recording").getAllKeys(id),
      );
    },
    /** Sources and references, excluding the placeholders left by removed recordings. */
    async conversationRecordings(id: string): Promise<string[]> {
      if (!id) return []; // The empty index key means no source, not a conversation.
      const tx = (await connect()).transaction(["recordings", "recordingLinks"]);
      const history = tx.objectStore("recordings");
      const [sources, refs] = await Promise.all([
        history.index("source").getAllKeys(id),
        tx.objectStore("recordingLinks").get(id),
      ]);
      const ids = new Set(parseRecordingIds(sources));
      const live = await Promise.all(
        parseRecordingIds(refs ?? []).map((key) => history.getKey(key)),
      );
      for (const key of live) if (key) ids.add(key);
      return [...ids];
    },
    /** Stores a message's files, then drops the oldest ones over the total. */
    async addFiles(conversationId: string, files: readonly { id: string; blob: Blob }[]) {
      const tx = (await connect()).transaction("attachments", "readwrite");
      const save = async () => {
        const createdAt = Date.now();
        for (const { id, blob } of files) {
          // A draft may retry its own upload, but cannot turn an original into an upload.
          if ((await tx.store.get(id))?.markdown) {
            tx.abort();
            throw Error("Attachment id in use");
          }
          await tx.store.put({ id, conversationId, createdAt, bytes: blob.size, blob });
        }
        await trimFiles(tx);
      };
      await Promise.all([save(), tx.done]);
    },
    async file(
      id: string,
      scope?: { conversationId: string; kind: "upload" | "markdown" },
    ): Promise<Blob | undefined> {
      const file = await (await connect()).get("attachments", id);
      if (!file) return;
      if (scope && file.conversationId !== scope.conversationId) return;
      if (scope && file.markdown !== (scope.kind === "markdown" ? true : undefined)) return;
      return file.blob;
    },
    async removeFiles(ids: readonly string[]) {
      const tx = (await connect()).transaction("attachments", "readwrite");
      const removeUpload = async (id: string) => {
        if (!(await tx.store.get(id))?.markdown) await tx.store.delete(id);
      };
      await Promise.all([...ids.map(removeUpload), tx.done]);
    },
    /** Files whose message was never saved, such as when the browser quit in between. */
    async sweepFiles() {
      const tx = (await connect()).transaction(["conversations", "attachments"], "readwrite");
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
