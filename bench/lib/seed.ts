// Replay the same v2 records the background writes, with the current chat
// selected for the window that will open the panel.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import type { ChatMessage, ChatPart, Mode } from "@sidesloth/core";

const source = { tabId: 1, title: "bench", url: "https://fixture.test/zh-long-article" };
const article = readFileSync(
  new URL("../fixtures/pages/zh-long-article.html", import.meta.url),
  "utf8",
)
  .replace(/<[^>]+>/g, " ")
  .repeat(3);

export function conversation(
  count: number,
  longAnswer: string | null = null,
  kind: Mode | "mixed" = "qa",
) {
  const messages: ChatMessage[] = [];
  const start = Date.now() - count;
  for (let i = 0; i < count; i++) {
    const mode = kind === "mixed" ? (i % 4 < 2 ? "qa" : "agent") : kind;
    const id = crypto.randomUUID();
    const createdAt = start + i;
    if (i % 2 === 0) {
      messages.push({
        id,
        role: "user",
        metadata: { mode, createdAt, windowId: 1, kind: "question" },
        parts: [
          { type: "text", text: `问题 ${i}：这一段讲了什么？` },
          { type: "data-page", data: source },
        ],
      });
      continue;
    }
    const parts: ChatPart[] = [];
    if (mode === "agent") {
      for (let part = 1; part <= 3; part++) {
        const offset = (i * 100 + part * 2000) % 10000;
        parts.push(
          { type: "step-start" },
          {
            type: "tool-read_tab",
            toolCallId: `${id}-${part}`,
            state: "output-available",
            input: { tabId: source.tabId, part },
            output: article.slice(offset, offset + 16000),
          },
        );
      }
    }
    parts.push(
      {
        type: "data-sources",
        data: [1, 2].map((label) => ({
          ...source,
          label,
          snapshotId: "bench",
          documentId: "bench",
          chunkId: `c${label}`,
          anchor: { start: "a", end: "b" },
          excerpt: "excerpt",
        })),
      },
      {
        type: "text",
        text:
          longAnswer ??
          `## 回答 ${i}\n\n- 第一点，**要点** 与 \`代码\` [1](cite:1)\n- 第二点 [2](cite:2)\n\n${"这是回答的正文，带一些长度。".repeat(12)}`,
      },
    );
    messages.push({
      id,
      role: "assistant",
      parts,
      metadata: {
        mode,
        createdAt,
        updatedAt: createdAt,
        runId: crypto.randomUUID(),
        model: "bench",
        calls: [],
        turn: { status: "done" },
      },
    });
  }
  return messages;
}

export function seed(page: Page, messages: ChatMessage[], count = 1) {
  const last = messages.at(-1)?.metadata;
  const status = last && "turn" in last && last.turn.status === "waiting" ? "waiting" : "";
  return page.evaluate(
    async ({ messages, count, status }) => {
      const chrome = Reflect.get(globalThis, "chrome") as {
        windows: { getCurrent(): Promise<{ id: number }> };
        storage: {
          session: {
            set(values: Record<string, string>): Promise<void>;
            remove(key: string): Promise<void>;
          };
        };
      };
      const key = `panel:conversation:${(await chrome.windows.getCurrent()).id}`;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("sidesloth", 4);
        request.onupgradeneeded = ({ oldVersion }) => {
          const db = request.result;
          if (oldVersion < 2) {
            const store = db.createObjectStore("conversations", { keyPath: "id" });
            store.createIndex("list", ["updatedAt", "status", "title", "host"]);
          }
          if (oldVersion < 3) {
            const files = db.createObjectStore("attachments", { keyPath: "id" });
            files.createIndex("conversation", "conversationId");
            files.createIndex("age", ["createdAt", "bytes"]);
          }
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
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const id = crypto.randomUUID();
      const tx = db.transaction("conversations", "readwrite");
      const store = tx.objectStore("conversations");
      store.clear();
      const now = Date.now();
      for (let i = 0; messages.length && i < count; i++) {
        store.put({
          version: 2,
          id: i === 0 ? id : crypto.randomUUID(),
          title: `bench ${i + 1}`,
          host: "fixture.test",
          status,
          createdAt: now - i - messages.length,
          updatedAt: now - i,
          messages,
        });
      }
      const size = store.count();
      db.close();
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      if (size.result !== (messages.length ? count : 0))
        throw new Error("missing benchmark records");
      if (messages.length && count === 1) await chrome.storage.session.set({ [key]: id });
      else await chrome.storage.session.remove(key);
      return id;
    },
    { messages: messages as unknown[], count, status },
  );
}
