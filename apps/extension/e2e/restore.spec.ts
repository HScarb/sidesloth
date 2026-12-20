import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";

declare const chrome: typeof browser;

const URL = "https://fixture.test/zh-short-news";

/** Writes a saved conversation straight into the extension's IndexedDB, as an earlier panel would have. */
function seed(helper: Page) {
  return helper.evaluate(async (url) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("sidesloth", 1);
      request.onupgradeneeded = () => {
        const conversations = request.result.createObjectStore("conversations", { keyPath: "id" });
        conversations.createIndex("updatedAt", "updatedAt");
        const messages = request.result.createObjectStore("messages", { keyPath: "id" });
        messages.createIndex("conversationId", "conversationId");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(["conversations", "messages"], "readwrite");
    tx.objectStore("conversations").put({ id: url, key: url, url, title: "old", updatedAt: 1 });
    const base = { conversationId: url, citations: [], error: null, calls: [], updatedAt: 2 };
    tx.objectStore("messages").put({
      ...base,
      id: "q",
      role: "user",
      kind: "question",
      text: "票价多少？",
      status: "done",
      createdAt: 1,
    });
    tx.objectStore("messages").put({
      ...base,
      id: "a",
      role: "assistant",
      kind: "answer",
      text: "票价为每人次 8 元 [1](cite:1)，后面还没",
      status: "streaming",
      createdAt: 2,
      citations: [
        {
          label: 1,
          url,
          snapshotId: "an-older-snapshot",
          chunkId: "c1",
          anchor: { start: "这段文字已经不在页面上了", end: "这段文字已经不在页面上了" },
          excerpt: "票价为每人次8元，持市民卡可享受八折优惠",
        },
      ],
    });
    await new Promise((resolve) => {
      tx.oncomplete = resolve;
    });
    db.close();
  }, URL);
}

function panel(helper: Page, click = false) {
  return helper.evaluate((press) => {
    const [view] = chrome.extension.getViews().filter((candidate) => candidate !== window);
    const doc = view && "document" in view ? (view.document as Document) : null;
    if (!doc) return null;
    if (press) doc.querySelector<HTMLButtonElement>("[data-cite='1']")?.click();
    const bubble = doc.querySelector("[data-role=user] p");
    const style = bubble && doc.defaultView?.getComputedStyle(bubble);
    return {
      bubble: style && { background: style.backgroundColor, text: style.color },
      messages: [...doc.querySelectorAll("[data-message]")].map((m) =>
        m.getAttribute("data-message"),
      ),
      users: [...doc.querySelectorAll("[data-role=user]")].map((m) => m.textContent),
      fallback: doc.querySelector("[data-fallback]")?.getAttribute("data-fallback") ?? null,
      excerpt: doc.querySelector("[data-fallback]")?.textContent ?? null,
    };
  }, click);
}

test("a saved page conversation is restored, an answer left streaming shows as stopped, and its old citation shows the excerpt", async ({
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  await seed(panelTab);
  await fixture.goto(URL);
  await fixture.bringToFront();
  await triggerAction(fixture);
  await expect.poll(async () => (await panel(panelTab))?.messages).toEqual(["stopped"]);
  const restored = await panel(panelTab);
  expect(restored?.users).toEqual(["票价多少？"]);
  expect(restored?.bubble).toEqual({
    background: "rgb(130, 114, 105)",
    text: "rgb(255, 255, 255)",
  });
  await panel(panelTab, true);
  await expect.poll(async () => (await panel(panelTab))?.fallback).toBe("content-changed");
  expect((await panel(panelTab))?.excerpt).toContain("持市民卡可享受八折优惠");
});
