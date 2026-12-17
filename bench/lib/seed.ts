// Writes a saved conversation into the extension's IndexedDB before the panel
// opens, the same shape the chat store writes, for the list replay scenarios.
import type { Page } from "@playwright/test";

export type SeedMessage = { role: "user" | "assistant"; text: string };

export function conversation(count: number, longAnswer: string | null): SeedMessage[] {
  const out: SeedMessage[] = [];
  for (let i = 0; i < count; i++) {
    if (i % 2 === 0) out.push({ role: "user", text: `问题 ${i}：这一段讲了什么？` });
    else {
      out.push({
        role: "assistant",
        text: `## 回答 ${i}\n\n- 第一点，**要点** 与 \`代码\` [1](cite:1)\n- 第二点 [2](cite:2)\n\n${"这是回答的正文，带一些长度。".repeat(12)}`,
      });
    }
  }
  if (longAnswer !== null) out.push({ role: "assistant", text: longAnswer });
  return out;
}

export function seed(page: Page, url: string, messages: readonly SeedMessage[]) {
  return page.evaluate(
    async ({ url, messages }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("sidesloth", 1);
        request.onupgradeneeded = () => {
          const c = request.result.createObjectStore("conversations", { keyPath: "id" });
          c.createIndex("updatedAt", "updatedAt");
          const m = request.result.createObjectStore("messages", { keyPath: "id" });
          m.createIndex("conversationId", "conversationId");
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = db.transaction(["conversations", "messages"], "readwrite");
      tx.objectStore("messages").clear();
      tx.objectStore("conversations").put({ id: url, key: url, url, title: "bench", updatedAt: 1 });
      const citation = (label: number) => ({
        label,
        url,
        snapshotId: "bench",
        chunkId: `c${label}`,
        anchor: { start: "a", end: "b" },
        excerpt: "excerpt",
      });
      messages.forEach((m, i) => {
        tx.objectStore("messages").put({
          id: `m${i}`,
          conversationId: url,
          role: m.role,
          kind: m.role === "user" ? "question" : "answer",
          text: m.text,
          citations: m.role === "user" ? [] : [citation(1), citation(2)],
          status: "done",
          error: null,
          calls: [],
          createdAt: i,
          updatedAt: i,
        });
      });
      await new Promise((resolve) => {
        tx.oncomplete = resolve;
      });
      db.close();
    },
    { url, messages },
  );
}
