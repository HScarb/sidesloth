import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";
import { providerSettings, storeModels } from "./models";
import { clickPanel, panelValues } from "./panel";

declare const chrome: typeof browser;

const KEY = "sk-test-ChatE2Eunique91";

async function openNews(fixture: Page, helper: Page, triggerAction: (page: Page) => Promise<void>) {
  await fixture.goto("https://fixture.test/zh-short-news");
  await fixture.bringToFront();
  await triggerAction(fixture);
  await expect.poll(() => panelValues(helper, "[data-access=granted]")).toHaveLength(1);
}

test("unknown service worker requests reach the egress guard", async ({
  context,
  extensionId,
  unexpected,
}) => {
  const worker = context.serviceWorkers().find((w) => new URL(w.url()).hostname === extensionId);
  if (!worker) throw new Error("Missing extension worker");
  const url = "https://provider.test/unexpected";
  await worker.evaluate((url) => fetch(url).catch(() => null), url);
  expect(unexpected).toEqual([url]);
  unexpected.pop(); // Only consume the canary. The fixture still fails on any other request.
});

test("without a provider the panel asks for one instead of offering summaries", async ({
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  await openNews(fixture, panelTab, triggerAction);
  await expect.poll(() => panelValues(panelTab, "[data-no-model]")).toHaveLength(1);
  expect(await panelValues(panelTab, "[data-suggestion], [data-summarize]")).toEqual([]);
  expect(await panelValues(panelTab, "[data-message]")).toEqual([]);
});

test("a summary reaches only the configured provider without a grant and keeps its key private", async ({
  context,
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  const provider: string[] = [];
  await context.route("https://provider.test/**", (route) => route.fulfill({ status: 401 }));
  context.on("request", (r) => {
    if (r.url().includes("provider.test")) provider.push(r.url());
  });
  const logs: string[] = [];
  context.on("console", (m) => logs.push(m.text()));
  await storeModels(
    panelTab,
    providerSettings({ endpoints: { chat: "https://provider.test/v1" }, key: KEY }),
  );
  await openNews(fixture, panelTab, triggerAction);
  await expect.poll(() => panelValues(panelTab, "[data-summarize]")).toHaveLength(1);
  await clickPanel(panelTab, "[data-summarize]");
  await expect.poll(() => panelValues(panelTab, "[data-message=failed]")).toHaveLength(1);
  expect(provider).toEqual(["https://provider.test/v1/chat/completions"]);
  const html = await panelTab.evaluate(() => {
    const view = chrome.extension.getViews().find((candidate) => candidate !== window);
    if (!view || !("document" in view)) throw new Error("Missing panel");
    return (view.document as Document).documentElement.outerHTML;
  });
  expect(html).not.toContain(KEY);
  expect(logs.join("\n")).not.toContain(KEY);
});
