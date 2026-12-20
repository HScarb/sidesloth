import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";
import { clickPanel, panelValues } from "./panel";

declare const chrome: typeof browser;

const KEY = "sk-test-ChatE2Eunique91";

async function summarize(
  fixture: Page,
  helper: Page,
  triggerAction: (page: Page) => Promise<void>,
) {
  await fixture.goto("https://fixture.test/zh-short-news");
  await fixture.bringToFront();
  await triggerAction(fixture);
  await expect.poll(() => panelValues(helper, "[data-access=granted]")).toHaveLength(1);
  await clickPanel(helper, "[data-summarize]");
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

test("summarizing without a provider asks for one and sends nothing", async ({
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  await summarize(fixture, panelTab, triggerAction);
  await expect
    .poll(() => panelValues(panelTab, "[data-error]", "data-error"))
    .toEqual(["no-provider"]);
  expect(await panelValues(panelTab, "[data-message]")).toEqual([]);
});

test("with the provider not granted, a summary fails as no-permission and sends nothing", async ({
  context,
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  const provider: string[] = [];
  context.on("request", (r) => {
    if (r.url().includes("provider.test")) provider.push(r.url());
  });
  const logs: string[] = [];
  context.on("console", (m) => logs.push(m.text()));
  await panelTab.evaluate(
    (key) =>
      chrome.storage.local.set({
        settings: {
          version: 1,
          provider: {
            kind: "openai-compatible",
            baseURL: "https://provider.test/v1",
            apiKey: key,
            mainModel: "main-model",
            cheapModel: null,
          },
        },
      }),
    KEY,
  );
  await summarize(fixture, panelTab, triggerAction);
  await expect
    .poll(() => panelValues(panelTab, "[data-message=failed]"))
    .toEqual([expect.stringMatching(/allow|允许/i)]);
  expect(provider).toEqual([]);
  const html = await panelTab.evaluate(() => {
    const view = chrome.extension.getViews().find((candidate) => candidate !== window);
    if (!view || !("document" in view)) throw new Error("Missing panel");
    return (view.document as Document).documentElement.outerHTML;
  });
  expect(html).not.toContain(KEY);
  expect(logs.join("\n")).not.toContain(KEY);
});
