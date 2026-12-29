import { expect, type Page } from "@playwright/test";
import { clickPanel, panelValues } from "./panel";
import { test } from "./provider";
import { ANSWER, box, serveVideos, VIDEO_A } from "./video-page";

const openPreferences = async (page: Page, extensionId: string) => {
  await page.goto(`chrome-extension://${extensionId}/options.html#/preferences`);
  return (name: string, value: string) =>
    page.locator(`[data-pref=${name}] [value="${value}"]`).click();
};
const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const DARK = "rgb(30, 30, 29)";
const LIGHT = "rgb(255, 255, 255)";

test("a chosen theme beats the system's on every page, and is there before anything is drawn", async ({
  context,
  extensionId,
  panelTab,
}) => {
  const options = await context.newPage();
  await panelTab.emulateMedia({ colorScheme: "light" });
  await options.emulateMedia({ colorScheme: "light" });
  const pick = await openPreferences(options, extensionId);
  expect(await background(options)).toBe(LIGHT);
  await pick("theme", "dark");
  await expect.poll(() => background(options)).toBe(DARK);
  await expect.poll(() => background(panelTab)).toBe(DARK);

  await panelTab.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.body) return;
      observer.disconnect();
      Object.assign(window, { firstTheme: document.documentElement.dataset.theme });
    }).observe(document, { childList: true, subtree: true });
  });
  await panelTab.reload();
  expect(await panelTab.evaluate(() => (window as { firstTheme?: string }).firstTheme)).toBe(
    "dark",
  );

  await pick("theme", "system");
  await expect.poll(() => background(panelTab)).toBe(LIGHT);
  await panelTab.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => background(panelTab)).toBe(DARK);
});

test("the largest text fits a 320 px panel without scrolling sideways", async ({
  context,
  extensionId,
  panelTab,
}) => {
  await panelTab.setViewportSize({ width: 320, height: 640 });
  const heading = panelTab.locator("h2").first();
  const size = () => heading.evaluate((el) => getComputedStyle(el).fontSize);
  expect(await size()).toBe("17px");
  const options = await context.newPage();
  const pick = await openPreferences(options, extensionId);
  await pick("textSize", "larger");
  await expect.poll(size).toBe("21.25px");
  const overflow = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter((el) => el.checkVisibility() && el.getBoundingClientRect().right > innerWidth + 0.5)
        .map((el) => el.outerHTML.slice(0, 120)),
    );
  expect(await overflow(panelTab)).toEqual([]);
  await panelTab.locator("[data-add]").focus();
  await panelTab.keyboard.press("Tab");
  const record = panelTab.locator("[data-record]");
  await expect(record).toBeFocused();
  await expect(record.locator("span")).toBeVisible();
  expect(await overflow(panelTab)).toEqual([]);
  // Exercise wider font metrics even on hosts where the default label fits.
  await record.locator("span").evaluate((el) => {
    el.style.letterSpacing = "0.15em";
  });
  expect(await overflow(panelTab)).toEqual([]);
  await options.setViewportSize({ width: 400, height: 700 });
  expect(await overflow(options)).toEqual([]);
});

test("a new interface language reaches both pages, but not over a message being written", async ({
  context,
  extensionId,
  panelTab,
}) => {
  const options = await context.newPage();
  const pick = await openPreferences(options, extensionId);
  const lang = (page: Page) => page.evaluate(() => document.documentElement.lang);
  await panelTab.locator("textarea").fill("half a question");
  await pick("uiLanguage", "zh-CN");
  await expect(options.locator("h1")).toHaveText("偏好设置");
  await expect(panelTab.locator("textarea")).toHaveValue("half a question");
  expect(await lang(panelTab)).toBe("en-US");

  // A file alone would be lost just the same.
  await panelTab.locator("textarea").fill("");
  await panelTab
    .locator("input[type=file]")
    .setInputFiles({ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("note") });
  await expect(panelTab.locator("[data-file]")).toHaveCount(1);
  await pick("uiLanguage", "en");
  await expect(options.locator("h1")).toHaveText("Preferences");
  await pick("uiLanguage", "zh-CN");
  await expect(options.locator("h1")).toHaveText("偏好设置");
  await panelTab.waitForTimeout(300);
  await expect(panelTab.locator("[data-file]")).toHaveCount(1);

  await panelTab.reload();
  await expect.poll(() => lang(panelTab)).toBe("zh-CN");
  await pick("uiLanguage", "en");
  await expect(options.locator("h1")).toHaveText("Preferences");
  await expect.poll(() => lang(panelTab)).toBe("en");
});

test("the video box, summary titles and prompts use the chosen language and system prompt", async ({
  context,
  extensionId,
  page,
  panelTab,
  provider,
  triggerAction,
}) => {
  await serveVideos(context);
  const options = await context.newPage();
  const pick = await openPreferences(options, extensionId);
  await options.locator("#system-prompt").fill("Conclusion first.");
  await pick("uiLanguage", "zh-CN");
  await expect(options.locator("h1")).toHaveText("偏好设置");
  await expect(options.locator("#system-prompt")).toHaveValue("Conclusion first.");
  await options.close();

  await page.goto(VIDEO_A);
  await page.bringToFront();
  const video = await provider.next();
  expect(video.body).toContain("zh-CN");
  expect(video.body).not.toContain("Conclusion first.");
  await expect(box(page).getByRole("status")).toHaveText("正在读取字幕");
  video.finish(ANSWER.join(""));
  await expect(box(page).getByRole("tab", { name: "章节" })).toBeVisible();

  await page.goto("https://fixture.test/zh-short-news");
  await page.bringToFront();
  await triggerAction(page);
  await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
  await clickPanel(panelTab, "[data-summarize]");
  const summary = await provider.next();
  expect(summary.body).toContain("Conclusion first.");
  expect(summary.body).toMatch(/Summarize this page[^}]*zh-CN/);
  summary.replay();
  await expect.poll(() => panelValues(panelTab, "[data-message=done]")).toHaveLength(1);
  await clickPanel(panelTab, "[data-history]");
  await expect
    .poll(async () => (await panelValues(panelTab, "[data-conversation]")).join())
    .toContain("总结");
});
