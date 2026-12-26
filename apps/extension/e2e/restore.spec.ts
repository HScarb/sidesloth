import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";
import { clickPanel, panelValues } from "./panel";

declare const chrome: typeof browser;

const URL = "https://fixture.test/zh-short-news";

/** Save the selection for the actual fixture window, not the helper's window. */
function seed(helper: Page) {
  return helper.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    if (!tab?.id) throw new Error("Missing fixture tab");
    const page = { tabId: tab.id, url, title: tab.title };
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
    for (const days of [0, 1, 2]) {
      const date = new Date();
      date.setHours(12, 0, 0, 0);
      const updatedAt = days ? date.setDate(date.getDate() - days) : Date.now();
      const createdAt = updatedAt - 1;
      const title = days ? `Earlier question ${days}` : "票价多少？";
      const status = days ? "" : "interrupted";
      tx.objectStore("conversations").put({
        version: 2,
        id: days ? crypto.randomUUID() : id,
        title,
        host: "fixture.test",
        status,
        updatedAt,
        createdAt,
        messages: [
          {
            id: crypto.randomUUID(),
            role: "user",
            metadata: { mode: "qa", windowId: tab.windowId, createdAt },
            parts: [
              { type: "text", text: title },
              { type: "data-page", data: page },
            ],
          },
          {
            id: crypto.randomUUID(),
            role: "assistant",
            metadata: {
              mode: "qa",
              model: "main-model",
              calls: [],
              runId: crypto.randomUUID(),
              createdAt,
              updatedAt,
              turn: { status: status || "done" },
            },
            parts: [
              { type: "text", text: "票价为每人次 8 元 [1](cite:1)" },
              {
                type: "data-sources",
                data: [
                  {
                    ...page,
                    documentId: crypto.randomUUID(),
                    label: 1,
                    snapshotId: "an-older-snapshot",
                    chunkId: "c1",
                    anchor: { start: "这段文字已经不在页面上了", end: "这段文字已经不在页面上了" },
                    excerpt: "票价为每人次8元，持市民卡可享受八折优惠",
                  },
                ],
              },
            ],
          },
        ],
      });
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    await chrome.storage.session.set({ [`panel:conversation:${tab.windowId}`]: id });
  }, URL);
}

test("only the selected window restores the interrupted answer, its excerpt and dated history", async ({
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  await fixture.goto(URL);
  await seed(panelTab);
  await fixture.bringToFront();
  await triggerAction(fixture);
  await expect
    .poll(() => panelValues(panelTab, "[data-message=interrupted] [data-resume]"))
    .toHaveLength(1);
  expect(await panelValues(panelTab, "[data-role=user] p")).toEqual(["票价多少？"]);
  await expect(panelTab.locator("[data-role]")).toHaveCount(0);
  const bubble = await panelTab.evaluate(() => {
    const view = chrome.extension.getViews().find((view) => view !== window);
    const doc = view && "document" in view ? (view.document as Document) : null;
    const element = doc?.querySelector("[data-role=user] p");
    const style = element && doc?.defaultView?.getComputedStyle(element);
    return style && { background: style.backgroundColor, text: style.color };
  });
  expect(bubble).toEqual({ background: "rgb(239, 238, 235)", text: "rgb(34, 34, 33)" });
  await expect.poll(() => panelValues(panelTab, "[data-cite='1']")).toHaveLength(1);
  await clickPanel(panelTab, "[data-cite='1']");
  await expect
    .poll(() => panelValues(panelTab, "[data-fallback=content-changed]"))
    .toEqual([expect.stringContaining("持市民卡可享受八折优惠")]);

  await panelTab.locator("[data-history]").click();
  const history = panelTab.getByRole("dialog");
  await expect(history.locator("h3")).toHaveText([
    /today|今天/i,
    /yesterday|昨天/i,
    /earlier|更早/i,
  ]);
  await expect(history.locator("[data-open-chat]")).toHaveText([
    /票价多少/,
    /Earlier question 1/,
    /Earlier question 2/,
  ]);
  await expect(history.locator("[data-status=interrupted]")).toHaveCount(1);
  const row = history.locator("[data-conversation]").last();
  await row.hover();
  await row.locator("[data-delete-chat]").click();
  await expect(history.locator("[data-conversation]")).toHaveCount(3);
  await row.locator("[data-confirm-delete]").click();
  await expect(history.locator("[data-conversation]")).toHaveCount(2);
  await expect(history.getByText("Earlier question 2")).toHaveCount(0);
});
