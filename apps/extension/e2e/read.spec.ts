import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";
import { clickPanel, openPageDetails, panelValues } from "./panel";

declare const chrome: typeof browser;

async function clickRead(helper: Page) {
  await openPageDetails(helper);
  await clickPanel(helper, "[data-doc=idle] button");
  await expect.poll(() => panelValues(helper, "[data-doc=ready]")).toHaveLength(1);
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
  await clickRead(panelTab);
  expect((await panelValues(panelTab, "[data-outline] button")).length).toBeGreaterThan(10);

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
  await clickRead(panelTab);
  await fixture.evaluate(() => {
    document.title = "A new title";
  });
  await expect.poll(() => panelValues(panelTab, "[data-page-title]")).toEqual(["A new title"]);
  await openPageDetails(panelTab);
  expect(await panelValues(panelTab, "[data-doc=ready]")).toHaveLength(1);
  await fixture.goto("https://fixture.test/en-mdn-using-fetch");
  await expect
    .poll(() => panelValues(panelTab, "[data-page-title]"))
    .toEqual([await fixture.title()]);
  await openPageDetails(panelTab);
  await expect.poll(() => panelValues(panelTab, "[data-doc=idle]")).toHaveLength(1);
});
