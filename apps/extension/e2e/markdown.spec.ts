import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";
import { clickPanel, closePanel, panelValues } from "./panel";
import { test as withProvider } from "./provider";

declare const chrome: typeof browser;

const NEWS = "https://fixture.test/zh-short-news";
const FARE = "持市民卡可享受八折优惠";
const LINK = "[data-document-result] [data-document-open]";
const READER = "[data-document-reader]";
const DRAFT = "[data-file] [data-document-open]";

async function extract(helper: Page, count: number) {
  await expect.poll(() => panelValues(helper, "[data-extract]:enabled")).toHaveLength(1);
  await clickPanel(helper, "[data-extract]");
  await expect.poll(() => panelValues(helper, LINK)).toHaveLength(count);
}

// A real side panel is not a Playwright Page. Reopen its saved chat in the helper for downloads.
async function reopen(panel: Page) {
  await closePanel(panel);
  await panel.locator("[data-history]").click();
  await panel.locator("[data-open-chat]").click();
}

function storedFiles(panel: Page) {
  return panel.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("sidesloth");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const count = db.transaction("attachments").objectStore("attachments").count();
          count.onsuccess = () => resolve(count.result);
          count.onerror = () => reject(count.error);
          db.close();
        };
      }),
  );
}

test("without a key, a signed-in, non-selectable article opens, exports and deletes locally", async ({
  context,
  page,
  panelTab: panel,
  triggerAction,
}) => {
  await context.addCookies([{ url: NEWS, name: "session", value: "subscriber" }]);
  await page.goto(NEWS);
  // Only the signed-in page renders this paragraph; fetching the fixture again won't find it.
  await page.locator(".article-body").evaluate((article) => {
    if (!document.cookie.includes("session=subscriber")) throw new Error("Not signed in");
    article.style.userSelect = "none";
    const paragraph = document.createElement("p");
    const code = document.createElement("code");
    code.textContent = "NIGHTBUS86";
    paragraph.append("会员专享：订票时输入优惠码 ", code, " 即可领取两张夜航体验券。");
    article.append(paragraph);
  });
  await expect(page.locator(".article-body")).toHaveCSS("user-select", "none");
  await page.bringToFront();
  await triggerAction(page);
  await expect.poll(() => panelValues(panel, "[data-access=granted]")).toHaveLength(1);
  await expect.poll(() => panelValues(panel, "[data-no-model]")).toHaveLength(1);
  expect(await panelValues(panel, "[data-role]")).toEqual([]);
  await extract(panel, 1);
  expect(await panelValues(panel, LINK)).toEqual([expect.stringMatching(/.+\.md/)]);
  expect(await panelValues(panel, READER)).toEqual([]);
  await clickPanel(panel, LINK);
  await expect.poll(() => panelValues(panel, READER)).toEqual([expect.stringContaining(FARE)]);
  await clickPanel(panel, `${READER} [data-document-locate]`);
  await expect.poll(() => page.evaluate(() => CSS.highlights.get("sidesloth-cite")?.size)).toBe(1);
  await clickPanel(panel, "[data-document-close]");
  await expect.poll(() => panelValues(panel, READER)).toEqual([]);
  expect(await panelValues(panel, DRAFT)).toEqual([]);

  await page.goto("https://one.test/");
  await reopen(panel);
  const reader = panel.locator(READER);
  await panel.locator(LINK).click();
  await expect(reader.locator("article code").filter({ hasText: "NIGHTBUS86" })).toBeVisible();
  await reader.locator("[data-document-raw]").click();
  const raw = reader.locator("pre");
  await expect(raw).toContainText("`NIGHTBUS86`");
  const pending = panel.waitForEvent("download");
  await reader.locator("[data-document-export]").click();
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/\.md$/);
  const markdown = readFileSync(await download.path(), "utf8");
  expect(markdown).toContain(FARE);
  expect(markdown).toContain("`NIGHTBUS86`");
  expect(markdown).not.toContain("我也想说两句的草稿");
  expect(markdown).toBe(await raw.textContent());
  await reader.locator("[data-document-close]").click();

  await panel.locator("[data-history]").click();
  const row = panel.locator("[data-conversation]");
  await row.hover();
  await row.locator("[data-delete-chat]").click();
  expect(await storedFiles(panel)).toBeGreaterThan(0);
  await row.locator("[data-confirm-delete]").click();
  await expect(row).toHaveCount(0);
  await expect(panel.locator(LINK)).toHaveCount(0);
  expect(await storedFiles(panel)).toBe(0);
});

withProvider(
  "only the chosen version joins the existing question and reopens on the sent file",
  async ({ page, panelTab: panel, provider, triggerAction }) => {
    await page.goto(NEWS);
    await page.bringToFront();
    await triggerAction(page);
    await expect.poll(() => panelValues(panel, "[data-access=granted]")).toHaveLength(1);
    const question = "按这版报道，市民卡优惠是多少？";
    await panel.evaluate((text) => {
      const view = chrome.extension.getViews().find((candidate) => candidate !== window);
      const input = (view as Window | undefined)?.document.querySelector("textarea");
      if (!input) throw new Error("Missing panel input");
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, question);
    await extract(panel, 1);
    const revised = "新版公告改为统一票价，不再接受市民卡优惠。";
    await page.getByText(FARE).evaluate((p, text) => {
      p.textContent = text;
    }, revised);
    await extract(panel, 2);

    // clickPanel picks the first matching result, even when both files have the same name.
    await clickPanel(panel, "[data-document-result] [data-document-attach]");
    await expect.poll(() => panelValues(panel, DRAFT)).toHaveLength(1);
    await clickPanel(panel, DRAFT);
    await expect.poll(() => panelValues(panel, READER)).toEqual([expect.stringContaining(FARE)]);
    await clickPanel(panel, "[data-document-close]");
    await expect.poll(() => panelValues(panel, READER)).toEqual([]);
    await clickPanel(panel, "[data-remove-file]");
    await expect.poll(() => panelValues(panel, DRAFT)).toEqual([]);
    await clickPanel(panel, LINK);
    await expect.poll(() => panelValues(panel, READER)).toEqual([expect.stringContaining(FARE)]);
    await clickPanel(panel, `${READER} [data-document-attach]`);
    await expect.poll(() => panelValues(panel, DRAFT)).toHaveLength(1);
    await expect.poll(() => panelValues(panel, "[data-send]:enabled")).toHaveLength(1);
    expect(provider.calls).toHaveLength(0);
    await clickPanel(panel, "[data-send]");
    const call = await provider.next();
    expect(call.body).toContain(question);
    expect(call.body.split(FARE)).toHaveLength(2);
    expect(call.body).not.toContain(revised);
    call.finish("Done.");
    await expect.poll(() => panelValues(panel, "[data-stop]")).toEqual([]);
    expect(provider.calls).toHaveLength(1);

    await reopen(panel);
    const reader = panel.locator(READER);
    await panel.locator(LINK).last().click();
    await expect(reader).toContainText(revised);
    await reader.locator("[data-document-close]").click();
    await panel.locator("[data-sent-file] [data-document-open]").click();
    await expect(reader).toContainText(FARE);
    await expect(reader).not.toContainText(revised);
  },
);

withProvider(
  "confirmed reading expands only the chosen disclosure and keeps the excerpt and digest separate",
  async ({ page, panelTab: panel, provider, triggerAction }) => {
    const url = "https://fixture.test/ferry-guide";
    const visible = "The first weekday boat leaves Willow Pier at 06:15.";
    const hidden = "The festival boat leaves Cedar Wharf at 23:40.";
    const label = "Additional festival departures";
    await page.route(url, (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<title>Canal ferry guide</title><article>
          <h2>Regular service</h2>
          <p>${visible} Boats run every half hour until sunset, stopping at the market and the old station before reaching the northern end of the canal.</p>
          <p>Allow ten minutes to walk from the railway platform to the pier. Tickets are available on the lower deck and are valid for a single crossing.</p>
          <h2>Holiday service</h2>
          <p>On public holidays, the last regular boat departs before the fireworks. A separate evening service is available during the summer festival.</p>
          <details><summary>${label}</summary>
            <p>${hidden} This sailing is direct to the south bank and does not call at the market. Bicycles are not permitted on the late service.</p>
          </details></article>`,
      }),
    );
    await page.goto(url);
    await page.bringToFront();
    await triggerAction(page);
    await expect.poll(() => panelValues(panel, "[data-access=granted]")).toHaveLength(1);
    await extract(panel, 1);
    await clickPanel(panel, LINK);
    await expect
      .poll(() => panelValues(panel, `${READER} aside`))
      .toEqual([expect.stringMatching(/collapsed|折叠/i)]);
    const [excerpt] = await panelValues(panel, `${READER} article`);
    expect(excerpt).toContain(visible);
    expect(excerpt).not.toContain(hidden);
    await clickPanel(panel, `${READER} [data-document-supplement]`);
    await expect
      .poll(() => panelValues(panel, `${READER} dialog strong`))
      .toEqual([expect.stringContaining("main-model")]);
    expect(provider.calls).toHaveLength(0);
    await clickPanel(panel, "[data-document-confirm]");
    const choose = await provider.next();
    const { messages } = JSON.parse(choose.body) as {
      messages: { role: string; content: string }[];
    };
    const inputs = messages.filter((m) => m.role === "user");
    expect(inputs).toHaveLength(1);
    const payload = /^<page>(.*)<\/page>$/.exec(inputs[0]?.content ?? "");
    expect(JSON.parse(payload?.[1] ?? "null")).toEqual({
      headings: ["Regular service", "Holiday service"],
      labels: [label],
    });
    for (const text of [visible, hidden, url]) expect(choose.body).not.toContain(text);
    const details = page.locator("article details");
    await expect(details).not.toHaveAttribute("open");
    choose.finish("[1]");
    await expect(details.locator("p")).toBeVisible();
    await reopen(panel);
    const links = panel.locator(LINK);
    const reader = panel.locator(READER);
    await expect(links).toHaveCount(2);
    await links.last().click();
    await expect(reader).toContainText(visible);
    await expect(reader).toContainText(hidden);
    await reader.locator("[data-document-previous]").click();
    await expect(reader.locator("article")).toHaveText(excerpt ?? "");
    await reader.locator("[data-document-close]").click();

    await links.last().click();
    await reader.locator("[data-document-digest]").click();
    await reader.getByRole("checkbox", { name: "Regular service" }).uncheck();
    expect(provider.calls).toHaveLength(1);
    await reader.locator("[data-document-confirm]").click();
    const digest = await provider.next();
    expect(digest.body).toContain(hidden);
    expect(digest.body).not.toContain(visible);
    const summary = "A late festival crossing serves the south bank.";
    digest.finish(summary);
    await expect(links).toHaveCount(3);
    await links.last().click();
    await expect(reader).toContainText(summary);
    await expect(reader).not.toContainText(hidden);
    await reader.locator("[data-document-attach]").click();
    await panel.locator(DRAFT).click();
    await expect(reader).toContainText(summary);
    await reader.locator("[data-document-close]").click();
    expect(provider.calls).toHaveLength(2);
    await panel.locator("textarea").fill("Which bank does the late boat serve?");
    await panel.locator("[data-send]").click();
    const question = await provider.next();
    expect(question.body).toContain(summary);
    for (const text of [visible, hidden]) expect(question.body).not.toContain(text);
    question.finish("The south bank.");
    await expect(panel.locator("[data-stop]")).toHaveCount(0);
  },
);
