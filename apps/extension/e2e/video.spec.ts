import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { clickPanel, panelValues } from "./panel";
import { test } from "./provider";
import { ANSWER, box, serveVideos, VIDEO_A, VIDEO_B, VIDEO_SILENT } from "./video-page";

declare const chrome: typeof browser;

const settings = (helper: Page, value: object) =>
  helper.evaluate((value) => chrome.storage.local.set({ "video-settings": value }), value);
const registered = (helper: Page) =>
  helper.evaluate(async () =>
    (await chrome.scripting.getRegisteredContentScripts()).map((script) => script.id).sort(),
  );
const height = async (page: Page) => (await box(page).boundingBox())?.height ?? 0;

test.beforeEach(async ({ context, panelTab }) => {
  await serveVideos(context);
  await expect.poll(() => registered(panelTab)).toEqual(["video-bilibili", "video-youtube"]);
});

test("a video is summarized by itself in a box that keeps its height, seeks and is remembered", async ({
  page,
  provider,
}) => {
  await page.goto(VIDEO_A);
  await page.bringToFront();
  const call = await provider.next();
  // Stacked rows retain the original viewport limit.
  await page.addStyleTag({ content: "#columns { display: block }" });
  expect(call.body).toContain("Sentence 12 about cold rooms.");
  expect(call.body).toContain("Lin's workshop");
  expect(call.body).toContain("About this video: frame insulation.");
  expect(call.body).not.toMatch(/Unrelated comment|Up next|Subscribed/);
  expect(call.body).toContain("[2] (0:40)");
  await expect(box(page).getByRole("status")).toHaveText("Reading captions");
  call.write(ANSWER[0]);
  await expect(box(page).getByText("seal them first")).toBeVisible();
  const points = box(page).getByRole("list");
  await expect(points).toHaveCSS("border-top-width", "1px");
  await expect(points).toHaveCSS("padding-top", "10px");
  const limit = Math.min(420, (page.viewportSize()?.height ?? 0) * 0.55);
  expect(await height(page)).toBeCloseTo(limit, 0);
  call.write("Filler. ".repeat(400));
  await expect(box(page).getByText("Filler.")).toBeVisible();
  expect(await height(page)).toBeCloseTo(limit, 0);
  call.finish(`\n\n${ANSWER[1]}`);
  await expect(box(page).getByText("main-model")).toBeVisible();
  expect(await height(page)).toBeLessThanOrEqual(limit + 1);
  expect(await page.locator("#secondary > :first-child").getAttribute("data-site")).toBe("youtube");

  await box(page).getByRole("tab", { name: "Chapters" }).click();
  const chapter = box(page).getByRole("button", { name: "2:00" });
  await expect(chapter).toBeVisible();
  await chapter.click();
  expect(await page.evaluate(() => document.querySelector("video")?.currentTime)).toBe(120);
  await page.evaluate(() =>
    document.querySelector("video")?.dispatchEvent(new Event("timeupdate")),
  );
  const active = box(page).locator(".now");
  await expect(active.locator("[data-seek]")).toHaveText("2:00");
  await expect(active.locator("h3")).toHaveText("What to fix");
  await expect(active.getByRole("button", { name: "Ask about this chapter" })).toBeVisible();

  await page.reload();
  await expect(box(page).getByText("Saved summary · main-model")).toBeVisible();
  await expect(box(page).getByText("Most cold comes from leaks.")).toBeVisible();
  expect(provider.calls).toHaveLength(1);
});

test("the panel separates the video overview from takeaways, not chapters", async ({
  page,
  provider,
  panelTab,
  triggerAction,
}) => {
  await settings(panelTab, { auto: false, youtube: true, bilibili: true });
  await page.goto(VIDEO_A);
  await page.bringToFront();
  await triggerAction(page);
  await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
  await clickPanel(panelTab, "[data-summarize]");
  const call = await provider.next();
  expect(call.body).toContain("About this video: frame insulation.");
  call.finish(ANSWER.join(""));
  await expect.poll(() => panelValues(panelTab, "[data-message=done]")).toHaveLength(1);
  await expect
    .poll(() =>
      panelTab.evaluate(() => {
        const view = chrome.extension.getViews().find((item) => item !== window) as
          | Window
          | undefined;
        if (!view) return [];
        return [...view.document.querySelectorAll(".summary-body > ul")].map(
          (list) => view.getComputedStyle(list).borderTopWidth,
        );
      }),
    )
    .toEqual(["1px", "0px", "0px"]);
});

test("the YouTube box fits the player across streaming, tab changes and narrow windows", async ({
  page,
  provider,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(VIDEO_A);
  await page.bringToFront();
  await page.addStyleTag({
    content: "#top { height: 78px } #movie_player, video { height: 536px }",
  });
  const call = await provider.next();
  call.write(ANSWER[0]);
  await expect(box(page).getByText("seal them first")).toBeVisible();
  await expect.poll(() => height(page)).toBe(536);
  call.write("More about leaks. ".repeat(200));
  await expect(box(page).getByText("More about leaks.")).toBeVisible();
  expect(await height(page)).toBe(536);
  call.finish(`\n\n${ANSWER[1]}`);
  const ask = box(page).getByRole("button", { name: "Ask more" });
  await expect(ask).toBeInViewport();
  const panel = box(page).getByRole("tabpanel");
  await panel.evaluate((node) => node.scrollTo(0, 90));
  await box(page).getByRole("tab", { name: "Chapters" }).click();
  await expect(box(page).getByRole("button", { name: "2:00" })).toBeVisible();
  expect(await height(page)).toBe(536);
  await box(page).getByRole("tab", { name: "Summary" }).click();
  expect(await panel.evaluate((node) => node.scrollTop)).toBe(90);
  await page.addStyleTag({ content: "#movie_player, video { height: 362px }" });
  await expect.poll(() => height(page)).toBe(362);
  await page.setViewportSize({ width: 800, height: 720 });
  await expect(page.locator("ytd-watch-metadata + [data-sidesloth-video]")).toBeVisible();
  await expect.poll(() => height(page)).toBe(396);
  await page.setViewportSize({ width: 1440, height: 400 });
  await expect.poll(() => height(page)).toBe(306);
  await expect(ask).toBeInViewport();
});

test("Bilibili fits below the uploader and excludes the comment bar", async ({
  page,
  panelTab,
}) => {
  await panelTab.evaluate(() =>
    chrome.storage.local.set({
      "video-summaries": [
        { key: "bilibili:av123:1", model: "local", text: "Keep warm. ".repeat(400) },
      ],
    }),
  );
  await page.route("https://www.bilibili.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><style>
      body { display:flex; margin:78px 0 } video { display:block; width:900px; height:579px }
      .right-container-inner { width:350px } .up-panel-container { height:95px }
    </style><div id="bilibili-player"><video></video><div style="height:50px">Comments</div></div>
    <div class="right-container-inner"><div class="up-panel-container"></div></div>`,
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("https://www.bilibili.com/video/av123/");
  await page.bringToFront();
  await expect(box(page).getByText("Keep warm.")).toBeVisible();
  await expect.poll(() => height(page)).toBe(484);
  await page.addStyleTag({ content: ".up-panel-container { height: 135px }" });
  await expect.poll(() => height(page)).toBe(444);
  await page.addStyleTag({ content: "video { display:none }" });
  await expect.poll(() => height(page)).toBe(420);
});

test("moving to another video drops the old answer and starts the new one", async ({
  page,
  provider,
}) => {
  await page.goto("https://www.youtube.com/");
  await page.bringToFront();
  await expect(box(page)).toHaveCount(0);
  await page.evaluate((url) => Reflect.get(window, "open_video")(url), VIDEO_A);
  const first = await provider.next();
  first.write("Old answer.");
  await expect(box(page).getByText("Old answer.")).toBeVisible();
  await page.evaluate((url) => Reflect.get(window, "open_video")(url), VIDEO_B);
  const second = await provider.next();
  await expect.poll(() => first.closed()).toBe(true);
  second.finish(ANSWER.join(""));
  await expect(box(page).getByText("Most cold comes from leaks.")).toBeVisible();
  await expect(box(page).getByText("Old answer.")).toHaveCount(0);
  await page.evaluate(() => Reflect.get(window, "open_video")("/"));
  await expect(box(page)).toHaveCount(0);
});

test("a tab in the background waits, and a private video waits for a real click", async ({
  context,
  page,
  panelTab,
  provider,
}) => {
  await context.addInitScript(() => {
    if (location.hostname === "www.youtube.com")
      addEventListener("DOMContentLoaded", () => Reflect.set(window, "isPrivate", true));
  });
  await panelTab.bringToFront();
  const opened = context.waitForEvent("page");
  await panelTab.evaluate((url) => chrome.tabs.create({ url, active: false }), VIDEO_A);
  const video = await opened;
  await video.waitForLoadState();
  await page.waitForTimeout(500);
  await expect(box(video)).toHaveCount(0);
  await video.bringToFront();
  const start = box(video).getByRole("button", { name: "Summarize", exact: true });
  await expect(start).toBeVisible();
  await video.evaluate(() => {
    const host = document.querySelector("[data-sidesloth-video]");
    host?.shadowRoot?.querySelector<HTMLElement>(".note button")?.click();
  });
  await page.waitForTimeout(300);
  expect(provider.calls).toHaveLength(0);
  await start.click();
  (await provider.next()).finish(ANSWER.join(""));
  await expect(box(video).getByText("main-model")).toBeVisible();
});

test("an ad is waited out; stopping keeps the text without saving it", async ({
  page,
  provider,
}) => {
  await page.addInitScript(() => {
    addEventListener("DOMContentLoaded", () =>
      document.getElementById("movie_player")?.classList.add("ad-showing"),
    );
  });
  await page.goto(VIDEO_A);
  await page.bringToFront();
  await expect(box(page).getByRole("status")).toHaveText("Waiting for the ad to end");
  expect(provider.calls).toHaveLength(0);
  await page.evaluate(() =>
    document.getElementById("movie_player")?.classList.remove("ad-showing"),
  );
  const call = await provider.next();
  call.write(ANSWER[0]);
  await expect(box(page).getByText("seal them first")).toBeVisible();
  await box(page).getByRole("button", { name: "Stop" }).click();
  await expect.poll(() => call.closed()).toBe(true);
  await expect(box(page).getByText("Stopped")).toBeVisible();
  await expect(box(page).getByText("seal them first")).toBeVisible();
  await page.evaluate((url) => Reflect.get(window, "open_video")(url), VIDEO_B);
  await provider.next();
  await page.evaluate((url) => Reflect.get(window, "open_video")(url), VIDEO_A);
  await provider.next();
});

test("the box follows a narrow window and the page's dark look, and keeps its keys", async ({
  page,
  provider,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(VIDEO_A);
  await page.bringToFront();
  (await provider.next()).finish(ANSWER.join(""));
  await expect(box(page).getByText("main-model")).toBeVisible();
  const card = box(page).locator(".card");
  await expect(card).not.toHaveClass(/dark/);
  await page.evaluate(() => document.documentElement.classList.add("night"));
  await expect(card).toHaveClass(/dark/);
  await page.setViewportSize({ width: 800, height: 800 });
  await expect(page.locator("ytd-watch-metadata + [data-sidesloth-video]")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator("#secondary > [data-sidesloth-video]:first-child")).toBeVisible();
  const below = await page.locator("#list").boundingBox();
  const own = await box(page).boundingBox();
  expect((below?.y ?? 0) - (own?.y ?? 0) - (own?.height ?? 0)).toBeCloseTo(20, 0);
  await box(page).getByRole("tab", { name: "Chapters" }).focus();
  await page.keyboard.press("k");
  await page.keyboard.press("Enter");
  await expect(box(page).getByRole("button", { name: "2:00" })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "keys"))).toEqual([]);
  await page.locator("#list").click();
  await page.keyboard.press("k");
  expect(await page.evaluate(() => Reflect.get(window, "keys"))).toEqual(["k"]);
});

test("without readable captions the box is one line, and a failed read can be tried again", async ({
  context,
  page,
  provider,
}) => {
  const site = await serveVideos(context);
  site.refuse = true;
  await page.goto(VIDEO_A);
  await page.bringToFront();
  await expect(box(page).getByText("could not be read")).toBeVisible();
  expect(await height(page)).toBeLessThan(130);
  site.refuse = false;
  await box(page).getByRole("button", { name: "Try again" }).click();
  (await provider.next()).finish(ANSWER.join(""));
  await expect(box(page).getByText("main-model")).toBeVisible();
  await page.evaluate((url) => Reflect.get(window, "open_video")(url), VIDEO_SILENT);
  await expect(box(page).getByText("no captions to summarize")).toBeVisible();
  expect(provider.calls).toHaveLength(1);
});

test("a cut-off answer says why under the message, and can be tried again", async ({
  page,
  provider,
}) => {
  await page.goto(VIDEO_A);
  await page.bringToFront();
  (await provider.next()).cutOff();
  await expect(box(page).getByText("reached the output limit")).toBeVisible();
  await expect(box(page).getByText("length", { exact: true })).toBeVisible();
  await box(page).getByRole("button", { name: "Try again" }).click();
  (await provider.next()).finish(ANSWER.join(""));
  await expect(box(page).getByText("main-model")).toBeVisible();
});

test("the menu turns automatic summaries off and hides the box", async ({
  page,
  panelTab,
  provider,
}) => {
  await page.goto(VIDEO_A);
  await page.bringToFront();
  (await provider.next()).finish(ANSWER.join(""));
  await expect(box(page).getByText("main-model")).toBeVisible();
  await box(page).getByRole("button", { name: "More", exact: true }).click();
  await box(page).getByRole("menuitemcheckbox").click();
  await expect
    .poll(() => panelTab.evaluate(() => chrome.storage.local.get("video-settings")))
    .toEqual({ "video-settings": { auto: false, youtube: true, bilibili: true, x: false } });
  await page.evaluate((url) => Reflect.get(window, "open_video")(url), VIDEO_B);
  await expect(box(page).getByRole("button", { name: "Summarize", exact: true })).toBeVisible();
  expect(await height(page)).toBeLessThan(130);

  await box(page).getByRole("button", { name: "More", exact: true }).click();
  await box(page).getByRole("menuitem", { name: "Hide on this site" }).click();
  await expect(box(page).getByRole("button", { name: "Undo" })).toBeVisible();
  await box(page).getByRole("button", { name: "Undo" }).click();
  await expect(box(page).getByRole("button", { name: "Summarize", exact: true })).toBeVisible();
  await box(page).getByRole("button", { name: "More", exact: true }).click();
  await box(page).getByRole("menuitem", { name: "Hide on this site" }).click();
  await expect.poll(() => registered(panelTab)).toEqual(["video-bilibili"]);
  await page.goto(VIDEO_B);
  await page.waitForTimeout(500);
  await expect(box(page)).toHaveCount(0);
  await settings(panelTab, { auto: true, youtube: true, bilibili: true });
  await expect.poll(() => registered(panelTab)).toEqual(["video-bilibili", "video-youtube"]);
  expect(provider.calls).toHaveLength(1);
});

test("Ask more opens the side panel, which answers from the captions and cites moments", async ({
  page,
  panelTab,
  provider,
}) => {
  await page.goto(VIDEO_A);
  await page.bringToFront();
  (await provider.next()).finish(ANSWER.join(""));
  await box(page).getByRole("button", { name: "Ask more" }).click();
  await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
  await expect
    .poll(() => panelValues(panelTab, "[data-video-context] p"))
    .toEqual([expect.stringContaining("seal them first")]);
  await expect(panelTab.locator("[data-video-context]")).toHaveCount(0);
  await clickPanel(panelTab, "[data-suggestion=detail]");
  expect(provider.calls).toHaveLength(1);
  await clickPanel(panelTab, "[data-send]");
  const call = await provider.next();
  expect(call.body).toContain("seal them first");
  expect(call.body).not.toContain("Where it leaks");
  expect(call.body).toContain("[3] (1:20)");
  expect(call.body).not.toContain("About this video");
  call.finish("Seal the frames first [3].");
  await expect.poll(() => panelValues(panelTab, "[data-cite]")).toEqual(["1:20"]);
  await clickPanel(panelTab, "[data-cite]");
  await expect
    .poll(() => page.evaluate(() => document.querySelector("video")?.currentTime))
    .toBe(80);
  await page.evaluate((url) => Reflect.get(window, "open_video")(url), VIDEO_SILENT);
  await expect(box(page).getByText("no captions to summarize")).toBeVisible();
  await clickPanel(panelTab, "[data-cite]");
  await expect
    .poll(() => panelValues(panelTab, "[data-fallback]", "data-fallback"))
    .toEqual(["other-page"]);
});

test("a chapter can travel without the caption page and does not replace an unfinished question", async ({
  page,
  panelTab,
  provider,
  triggerAction,
}) => {
  await page.goto(VIDEO_A);
  await page.bringToFront();
  (await provider.next()).finish(ANSWER.join(""));
  await expect(box(page).getByText("main-model")).toBeVisible();
  await triggerAction(page);
  await expect.poll(() => panelValues(panelTab, "[data-suggestion=checklist]")).toHaveLength(1);
  await clickPanel(panelTab, "[data-suggestion=checklist]");
  await box(page).getByRole("tab", { name: "Chapters" }).click();
  await box(page).getByRole("button", { name: "Ask about this chapter" }).nth(1).click();
  await expect.poll(() => panelValues(panelTab, "[data-video-offer]")).toHaveLength(1);
  expect(await panelValues(panelTab, "[data-video-context]")).toHaveLength(0);
  await clickPanel(panelTab, "[data-video-fork]");
  await expect
    .poll(() => panelValues(panelTab, "[data-video-context] p"))
    .toEqual([expect.stringContaining("Doors")]);
  await clickPanel(panelTab, "[data-detach]");
  await clickPanel(panelTab, "[data-suggestion=detail]");
  await clickPanel(panelTab, "[data-send]");
  const sent = await provider.next();
  expect(sent.body).toContain("What to fix");
  expect(sent.body).not.toMatch(/seal them first|Where it leaks|Sentence 12|About this video/);
  sent.finish("Use a strip.");
  await expect.poll(() => panelValues(panelTab, "[data-message=done]")).toHaveLength(1);
  await expect
    .poll(() => panelValues(panelTab, "[data-sent-video]"))
    .toEqual([expect.stringContaining("2:00")]);
  await clickPanel(panelTab, "[data-video-return]");
  await expect.poll(() => panelValues(panelTab, "[data-send]:enabled")).toHaveLength(1);
  expect(provider.calls).toHaveLength(2);
});
