import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";

declare const chrome: typeof browser;

function panel(helper: Page) {
  return helper.evaluate(() => {
    const [view] = chrome.extension.getViews().filter((candidate) => candidate !== window);
    const doc = view && "document" in view ? (view.document as Document) : null;
    return {
      doc: doc?.querySelector("[data-doc]")?.getAttribute("data-doc") ?? null,
      text: doc?.querySelector("[data-doc]")?.textContent ?? null,
    };
  });
}

async function clickRead(helper: Page) {
  await helper.evaluate(() => {
    const [view] = chrome.extension.getViews().filter((candidate) => candidate !== window);
    const doc = view && "document" in view ? (view.document as Document) : null;
    const button = doc?.querySelector<HTMLButtonElement>("[data-doc=idle] button");
    if (!button) throw new Error("Missing read button");
    button.click();
  });
}

test("reading a long page makes no outside requests and leaves nothing on the page", async ({
  context,
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  const outside: string[] = [];
  context.on("request", (request) => {
    if (
      !request.url().startsWith("https://fixture.test/") &&
      !request.url().startsWith("chrome-extension:")
    ) {
      outside.push(request.url());
    }
  });
  await fixture.goto("https://fixture.test/zh-long-article");
  await fixture.bringToFront();
  const mainBefore = await fixture.evaluate(() => Object.keys(window));
  await triggerAction(fixture);
  await expect.poll(() => panel(panelTab)).toMatchObject({ doc: "idle" });
  await clickRead(panelTab);
  await expect.poll(() => panel(panelTab)).toMatchObject({ doc: "ready" });
  expect((await panel(panelTab)).text).toMatch(/1\d|\d{2}/);

  const leftovers = await panelTab.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://fixture.test/*" });
    if (!tab?.id) throw new Error("Missing target");
    const target = { tabId: tab.id };
    const [probe] = await chrome.scripting.executeScript({
      target,
      func: () => {
        const found: string[] = [];
        for (const key of Reflect.ownKeys(globalThis)) {
          try {
            const value = Reflect.get(globalThis, key);
            const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
            if (text.includes("送书到村")) found.push(String(key));
          } catch {
            // Getters that throw or cyclic values cannot hold a copied article.
          }
        }
        return found;
      },
    });
    return probe?.result;
  });
  expect(leftovers).toEqual([]);
  expect(await fixture.evaluate(() => Object.keys(window))).toEqual(mainBefore);
  expect(outside).toEqual([]);
});

test("a title change keeps the snapshot and a navigation drops it", async ({
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  await fixture.goto("https://fixture.test/zh-short-news");
  await fixture.bringToFront();
  await triggerAction(fixture);
  await expect.poll(() => panel(panelTab)).toMatchObject({ doc: "idle" });
  await clickRead(panelTab);
  await expect.poll(() => panel(panelTab)).toMatchObject({ doc: "ready" });
  await fixture.evaluate(() => {
    document.title = "A new title";
  });
  await expect
    .poll(() =>
      panelTab.evaluate(() => {
        const [view] = chrome.extension.getViews().filter((candidate) => candidate !== window);
        const doc = view && "document" in view ? (view.document as Document) : null;
        return doc?.querySelector("h2")?.textContent;
      }),
    )
    .toBe("A new title");
  expect((await panel(panelTab)).doc).toBe("ready");
  await fixture.goto("https://fixture.test/en-mdn-using-fetch");
  await expect.poll(async () => (await panel(panelTab)).doc).not.toBe("ready");
});
