import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { askAgent, clickPanel, closePanel, panelValues } from "./panel";
import { test } from "./provider";

declare const chrome: typeof browser;

const NEWS = "https://fixture.test/zh-short-news";
const FARE = "持市民卡可享受八折优惠";

async function anotherTab(helper: Page, url: string) {
  const opened = helper.context().waitForEvent("page");
  const tabId = await helper.evaluate(async (news) => {
    const [first] = await chrome.tabs.query({ url: news });
    if (!first) throw new Error("Missing fixture window");
    const tab = await chrome.tabs.create({
      windowId: first.windowId,
      url: "about:blank",
      active: false,
    });
    if (!tab.id) throw new Error("Missing tab id");
    return tab.id;
  }, NEWS);
  const tab = await opened;
  // Let Playwright attach its local fixture routes before the first navigation.
  await tab.goto(url);
  return { tabId, tab };
}

test.beforeEach(async ({ page, panelTab, triggerAction, provider }) => {
  await page.goto(NEWS);
  await page.bringToFront();
  await triggerAction(page);
  await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
  expect(provider.calls).toHaveLength(0);
});

test("a QA thought streams, survives reopening and stays out of the next request", async ({
  page,
  panelTab,
  provider,
  triggerAction,
}) => {
  await clickPanel(panelTab, "[data-suggestion=checklist]");
  expect(provider.calls).toHaveLength(0);
  await clickPanel(panelTab, "[data-send]");
  const call = await provider.next();
  call.think("Check [1]\n");
  const thought = () => panelValues(panelTab, "[data-thought]");
  await expect.poll(thought).toEqual([expect.stringContaining("Check [1]")]);
  call.think("Inspect the date");
  await expect.poll(thought).toEqual([expect.stringContaining("Inspect the date")]);
  call.finish("Confirmed.");
  await expect.poll(() => panelValues(panelTab, "[data-message=done] p")).toEqual(["Confirmed."]);
  await closePanel(panelTab);
  await triggerAction(page);
  await expect
    .poll(() => panelValues(panelTab, "[data-thought]", "aria-expanded"))
    .toEqual(["false"]);
  await clickPanel(panelTab, "[data-thought]");
  await expect
    .poll(() => panelValues(panelTab, "[data-message=done]"))
    .toEqual([expect.stringContaining("Check [1]\nInspect the date")]);
  await panelTab.locator("[data-history]").click();
  await panelTab.locator("[data-open-chat]").click();
  await expect(panelTab.locator("[data-message=done]")).toHaveCount(1);
  await panelTab.locator("[data-detach]").click();
  await panelTab.getByRole("textbox").fill("Follow up");
  await panelTab.getByRole("textbox").press("Enter");
  const next = await provider.next();
  expect(next.body).toContain("Confirmed.");
  expect(next.body).not.toContain("Inspect the date");
  next.finish("Followed up.");
  await expect(panelTab.locator("[data-message=done]")).toHaveCount(2);
});

test("switching tabs and reopening the panel rejoins exactly one background stream", async ({
  page,
  panelTab,
  provider,
  triggerAction,
}) => {
  const { tab } = await anotherTab(panelTab, "https://two.test/");
  await clickPanel(panelTab, "[data-summarize]");
  const call = await provider.next();
  expect(call.body).toContain(FARE);
  call.write("First ");
  const running = () => panelValues(panelTab, "[data-message=running]");
  await expect.poll(running).toEqual([expect.stringContaining("First")]);
  await tab.bringToFront();
  await expect.poll(() => panelValues(panelTab, "[data-page-title]")).toEqual(["two.test"]);
  expect(await running()).toEqual([expect.stringContaining("First")]);
  expect(await panelValues(panelTab, "[data-role=user]")).toEqual([
    expect.stringContaining(await page.title()),
  ]);
  await closePanel(panelTab);
  call.write("middle ");
  await triggerAction(tab);
  await expect.poll(running).toEqual([expect.stringContaining("First middle")]);
  call.finish("last");
  await expect
    .poll(() => panelValues(panelTab, "[data-message=done] p"))
    .toEqual(["First middle last"]);
  expect(provider.calls).toHaveLength(1);
});

test("a terminated background leaves an interrupted answer; regenerate replaces it in place", async ({
  context,
  page,
  panelTab,
  provider,
  triggerAction,
}) => {
  await clickPanel(panelTab, "[data-summarize]");
  const call = await provider.next();
  call.write("Incomplete answer");
  await expect
    .poll(() => panelValues(panelTab, "[data-message=running]"))
    .toEqual([expect.stringContaining("Incomplete answer")]);
  await closePanel(panelTab);
  const session = await context.newCDPSession(page);
  try {
    await session.send("ServiceWorker.enable");
    await session.send("ServiceWorker.stopAllWorkers");
  } finally {
    await session.detach();
  }
  await expect.poll(call.closed).toBe(true);
  await triggerAction(page);
  await expect
    .poll(() => panelValues(panelTab, "[data-message=interrupted] [data-resume]"))
    .toHaveLength(1);
  expect(provider.calls).toHaveLength(1);
  await clickPanel(panelTab, "[data-resume]");
  const retry = await provider.next();
  expect(retry.body).toContain(FARE);
  retry.finish("Regenerated");
  await expect.poll(() => panelValues(panelTab, "[data-message=done] p")).toEqual(["Regenerated"]);
  expect(await panelValues(panelTab, "[data-role]", "data-role")).toEqual(["user", "assistant"]);
});

test("a provider withholding headers for 25 seconds times out instead of losing the worker", async ({
  panelTab,
  provider,
}) => {
  test.setTimeout(75_000);
  const started = performance.now();
  await clickPanel(panelTab, "[data-summarize]");
  const call = await provider.next();
  await expect.poll(call.closed, { timeout: 40_000 }).toBe(true);
  expect(performance.now() - started).toBeGreaterThanOrEqual(25_000);
  await expect
    .poll(() => panelValues(panelTab, "[data-message=failed] [data-error=timeout]"), {
      timeout: 40_000,
    })
    .toHaveLength(1);
  expect(await panelValues(panelTab, "[data-stop]")).toEqual([]);
});

test("a detached question sends no page; a follow-up from another window updates the original panel", async ({
  page,
  panelTab,
  provider,
}) => {
  await clickPanel(panelTab, "[data-detach]");
  await expect.poll(() => panelValues(panelTab, "[data-page]")).toEqual([]);
  await panelTab.evaluate(() => {
    const view = chrome.extension.getViews().find((view) => view !== window);
    const doc = view && "document" in view ? (view.document as Document) : null;
    const input = doc?.querySelector("textarea");
    if (!input) throw new Error("Missing input");
    input.value = "What is fetch?";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await clickPanel(panelTab, "[data-send]");
  const first = await provider.next();
  expect(first.body).toContain("What is fetch?");
  for (const value of [NEWS, await page.title(), FARE]) expect(first.body).not.toContain(value);
  first.replay();
  await expect
    .poll(() => panelValues(panelTab, "[data-message=done]"))
    .toEqual([expect.stringContaining("The page explains fetch")]);
  expect(await panelValues(panelTab, "[data-cite]")).toEqual([]);
  expect(await panelValues(panelTab, "[data-role=user]")).toEqual(["What is fetch?"]);

  await expect(panelTab.locator("[data-role]")).toHaveCount(0);
  await panelTab.locator("[data-history]").click();
  await panelTab.locator("[data-open-chat]").click();
  await expect(panelTab.locator("[data-message=done]")).toHaveCount(1);
  await panelTab.locator("[data-detach]").click();
  await panelTab.getByRole("textbox").fill("Follow-up from window two");
  await panelTab.getByRole("textbox").press("Enter");
  const second = await provider.next();
  expect(second.body).toContain("The page explains fetch");
  second.finish("Shared answer");
  await expect
    .poll(() => panelValues(panelTab, "[data-message=done]"))
    .toEqual([expect.stringContaining("explains fetch"), expect.stringContaining("Shared answer")]);
  await panelTab.locator("[data-new-chat]").click();
  await expect(panelTab.locator("[data-role]")).toHaveCount(0);
  expect(await panelValues(panelTab, "[data-role=user] p")).toEqual([
    "What is fetch?",
    "Follow-up from window two",
  ]);
});

test("deleting a running chat requires confirmation and stops the request in the other window", async ({
  panelTab,
  provider,
}) => {
  await clickPanel(panelTab, "[data-summarize]");
  const call = await provider.next();
  call.write("Before deletion");
  await expect
    .poll(() => panelValues(panelTab, "[data-message=running]"))
    .toEqual([expect.stringContaining("Before deletion")]);
  await panelTab.locator("[data-history]").click();
  const row = panelTab.locator("[data-conversation]");
  await expect(row.locator("[data-status=running]")).toBeVisible();
  await row.hover();
  await row.locator("[data-delete-chat]").click();
  await expect(row).toContainText(/stop|停止/i);
  expect(call.closed()).toBe(false);
  await row.locator("[data-confirm-delete]").click();
  await expect(row).toHaveCount(0);
  await expect.poll(call.closed).toBe(true);
  await expect.poll(() => panelValues(panelTab, "[data-suggestion]")).toHaveLength(3);
  expect(await panelValues(panelTab, "[data-role]")).toEqual([]);
});

test("Agent sees the full URL and can read another site without prompting", async ({
  panelTab,
  provider,
}) => {
  const { tabId } = await anotherTab(panelTab, "https://one.test/#private-fragment");
  await askAgent(panelTab, "Compare this with my other tab.");
  const first = await provider.next();
  expect(first.body).toContain("list_tabs");
  first.tool("list_tabs", {});
  const list = await provider.next();
  expect(list.body).toContain("https://one.test/");
  expect(list.body).toContain("private-fragment");
  list.tool("read_tab", { tabId });
  const read = await provider.next();
  expect(read.body).toContain("Local page");
  read.finish("Read the other site");
  await expect
    .poll(() => panelValues(panelTab, "[data-message=done]"))
    .toEqual([expect.stringContaining("Read the other site")]);
});

test("Q&A reads two attached tabs and follows a citation to the second document", async ({
  panelTab,
  provider,
}) => {
  const { tabId, tab } = await anotherTab(panelTab, "https://fixture.test/zh-long-article");
  await clickPanel(panelTab, "[data-suggestion=compare]");
  const choice = `[data-tab='${tabId}']`;
  await expect.poll(() => panelValues(panelTab, choice)).toHaveLength(1);
  await clickPanel(panelTab, choice);
  await expect.poll(() => panelValues(panelTab, "[data-picker]")).toEqual([]);
  await expect.poll(() => panelValues(panelTab, "[data-send]:enabled")).toHaveLength(1);
  expect(await panelValues(panelTab, `[data-ref='${tabId}']`)).toHaveLength(1);
  expect(await panelValues(panelTab, "[data-summarize]")).toEqual([]);
  expect(provider.calls).toHaveLength(0);
  await clickPanel(panelTab, "[data-send]");
  const call = await provider.next();
  expect(call.body).not.toContain("list_tabs");
  expect(call.body).toContain(FARE);
  const content = JSON.parse(call.body).messages.at(-1).content as string;
  const second = content.split(tab.url())[1] ?? "";
  const label = second.match(/\[(\d+)\]/)?.[1];
  expect(Number(label)).toBeGreaterThan(1);
  call.finish(`From both pages [1] [${label}].`);
  await expect.poll(() => panelValues(panelTab, "[data-message=done] [data-cite]")).toHaveLength(2);
  expect(await panelValues(panelTab, "[data-ref]")).toHaveLength(1);
  await clickPanel(panelTab, `[data-cite='${label}']`);
  await expect.poll(() => panelValues(panelTab, "[data-page-title]")).toEqual([await tab.title()]);
  await expect.poll(() => tab.evaluate(() => CSS.highlights.get("sidesloth-cite")?.size)).toBe(1);
});

test("Agent can read a referenced tab without listing or preloading the pages", async ({
  panelTab,
  provider,
}) => {
  const { tabId } = await anotherTab(panelTab, "https://fixture.test/zh-long-article");
  await clickPanel(panelTab, "[data-add]");
  const choice = `[data-tab='${tabId}']`;
  await expect.poll(() => panelValues(panelTab, choice)).toHaveLength(1);
  await clickPanel(panelTab, choice);
  await clickPanel(panelTab, "[data-add]");
  await askAgent(panelTab, "Compare this with my other tab.");
  const first = await provider.next();
  expect(first.body).toContain(`<page tabId=${tabId} `);
  expect(first.body).not.toContain(FARE);
  expect(first.body).not.toContain("二〇二三年四月");
  first.tool("read_tab", { tabId });
  const read = await provider.next();
  expect(read.body).toContain("二〇二三年四月");
  read.finish("Found it [1].");
  await expect.poll(() => panelValues(panelTab, "[data-message=done] [data-cite]")).toHaveLength(1);
});

test("Agent reads a second tab, expands its tool result and switches to the cited passage", async ({
  panelTab,
  provider,
}) => {
  const { tabId, tab } = await anotherTab(panelTab, "https://fixture.test/zh-long-article");
  await askAgent(panelTab, "Compare this with my other tab.");
  (await provider.next()).tool("list_tabs", {});
  const list = await provider.next();
  expect(list.body).toContain(tab.url());
  list.tool("read_tab", { tabId });
  const passages = await provider.next();
  expect(passages.body).toContain("二〇二三年四月");
  passages.finish("From the other tab [1].");
  await expect
    .poll(() => panelValues(panelTab, "[data-message=done] [data-cite='1']"))
    .toHaveLength(1);
  await clickPanel(panelTab, "[data-steps=work]");
  await clickPanel(panelTab, "[data-steps=group]");
  await expect.poll(() => panelValues(panelTab, "[data-step]")).toHaveLength(2);
  expect(await panelValues(panelTab, "[data-step-detail]")).toEqual([]);
  await clickPanel(panelTab, "div:last-child > [data-step]");
  await expect
    .poll(() => panelValues(panelTab, "[data-step-detail]"))
    .toEqual([expect.stringContaining("二〇二三年四月")]);
  await clickPanel(panelTab, "[data-cite='1']");
  await expect.poll(() => panelValues(panelTab, "[data-page-title]")).toEqual([await tab.title()]);
  await expect.poll(() => tab.evaluate(() => CSS.highlights.get("sidesloth-cite")?.size)).toBe(1);
});

test("the model chosen in the menu answers the next message, over its own protocol", async ({
  panelTab,
  provider,
}) => {
  await clickPanel(panelTab, "[data-summarize]");
  const first = await provider.next();
  expect(first).toMatchObject({ protocol: "chat", model: "main-model" });
  first.replay();
  await expect.poll(() => panelValues(panelTab, "[data-message=done]")).toHaveLength(1);
  await clickPanel(panelTab, "[data-model-menu]");
  await clickPanel(panelTab, '[data-model="claude-e2e"]');
  await expect
    .poll(() => panelValues(panelTab, "[data-model-menu]"))
    .toEqual([expect.stringContaining("claude-e2e")]);
  const choice = await panelTab.evaluate(() => chrome.storage.local.get("model-choice"));
  expect(choice).toMatchObject({ "model-choice": { selected: { model: "claude-e2e" } } });
  await clickPanel(panelTab, "[data-summarize]");
  const second = await provider.next();
  expect(second).toMatchObject({ protocol: "anthropic", model: "claude-e2e" });
  second.replay();
  await expect.poll(() => panelValues(panelTab, "[data-message=done]")).toHaveLength(2);
  expect(provider.calls).toHaveLength(2);
});
