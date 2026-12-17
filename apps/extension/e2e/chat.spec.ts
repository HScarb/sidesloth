import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";

declare const chrome: typeof browser;

const KEY = "sk-test-ChatE2Eunique91";

type Query = "doc" | "error" | "messages" | "click-summarize" | "html";

/** Reads or clicks in the real side panel from the helper tab. */
function inPanel(helper: Page, query: Query) {
  return helper.evaluate((what) => {
    const [view] = chrome.extension.getViews().filter((candidate) => candidate !== window);
    const doc = view && "document" in view ? (view.document as Document) : null;
    if (!doc) return null;
    if (what === "doc") return doc.querySelector("[data-doc]")?.getAttribute("data-doc") ?? null;
    if (what === "error")
      return doc.querySelector("[data-error]")?.getAttribute("data-error") ?? null;
    if (what === "html") return doc.documentElement.outerHTML;
    if (what === "messages") {
      return [...doc.querySelectorAll("[data-message]")].map((m) => ({
        status: m.getAttribute("data-message"),
        text: m.textContent,
      }));
    }
    doc.querySelector<HTMLButtonElement>("[data-summarize]")?.click();
    return null;
  }, query);
}

async function open(fixture: Page, helper: Page, triggerAction: (page: Page) => Promise<void>) {
  await fixture.goto("https://fixture.test/zh-short-news");
  await fixture.bringToFront();
  await triggerAction(fixture);
  await expect.poll(() => inPanel(helper, "doc")).toBe("idle");
}

test("summarizing without a provider asks for one and sends nothing", async ({
  context,
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  const outside: string[] = [];
  context.on("request", (r) => {
    if (!/^(chrome-extension|https:\/\/fixture\.test)/.test(r.url())) outside.push(r.url());
  });
  await open(fixture, panelTab, triggerAction);
  await inPanel(panelTab, "click-summarize");
  await expect.poll(() => inPanel(panelTab, "error")).toBe("no-provider");
  expect(await inPanel(panelTab, "messages")).toEqual([]);
  expect(outside).toEqual([]);
});

test("with the provider not granted, a summary reads the page, fails as no-permission and sends nothing", async ({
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
  await open(fixture, panelTab, triggerAction);
  await inPanel(panelTab, "click-summarize");
  await expect
    .poll(() => inPanel(panelTab, "messages"))
    .toEqual([{ status: "error", text: expect.stringMatching(/allow|允许/i) }]);
  expect(await inPanel(panelTab, "doc")).toBe("ready");
  expect(provider).toEqual([]);
  expect(await inPanel(panelTab, "html")).not.toContain(KEY);
  expect(logs.join("\n")).not.toContain(KEY);
});
