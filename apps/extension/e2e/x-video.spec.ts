import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./provider";
import { DETAIL, HOME, openX, serveX } from "./x-video-page";

declare const chrome: typeof browser;

const card = (page: Page) => page.locator("[data-sidesloth-x=card]");
const picks = (page: Page) => page.locator("[data-sidesloth-x=pick]").getByRole("button");
const pick = (page: Page, name: string) =>
  picks(page).and(page.getByRole("button", { name: new RegExp(name, "i") }));
const push = (page: Page, url: string) =>
  page.evaluate((url) => history.pushState(null, "", url), url);
const registered = (panel: Page) =>
  panel.evaluate(async () =>
    (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id),
  );

async function setX(panel: Page, x: boolean | null) {
  await panel.evaluate(
    (x) =>
      x === null
        ? chrome.storage.local.remove("video-settings")
        : chrome.storage.local.set({
            "video-settings": { auto: true, youtube: true, bilibili: true, x },
          }),
    x,
  );
  await expect
    .poll(async () => (await registered(panel)).includes("video-x"), {
      message: `video-x should be ${x ? "registered" : "unregistered"}`,
    })
    .toBe(!!x);
}

test.beforeEach(async ({ page, panelTab }) => {
  await serveX(page);
  await expect.poll(() => registered(panelTab)).toContain("video-youtube");
  expect(await registered(panelTab)).not.toContain("video-x");
});

test("X is opt-in; disabling or deleting settings removes live UI and aborts a stream", async ({
  page,
  panelTab,
  provider,
}) => {
  await openX(page, DETAIL);
  await expect(page.locator("[data-sidesloth-x]")).toHaveCount(0);
  for (const off of [false, null]) {
    await setX(panelTab, true);
    await openX(page, HOME);
    await pick(page, "Finch").click();
    const call = await provider.next();
    call.write("In progress.");
    await expect(card(page).getByText("In progress.")).toBeVisible();
    await setX(panelTab, off);
    await expect(page.locator("[data-sidesloth-x]")).toHaveCount(0);
    await expect.poll(call.closed).toBe(true);
  }
  expect(provider.calls).toHaveLength(2);
});

test("only a trusted detail click sends the original captions; the feed reuses that result", async ({
  page,
  panelTab,
  provider,
}) => {
  await setX(panelTab, true);
  await openX(page, DETAIL);
  const box = card(page);
  await expect(page.locator("#people + [data-sidesloth-x=card] + #trends")).toBeVisible();
  await expect(picks(page)).toHaveCount(0);
  const start = box.getByRole("button");
  await start.dispatchEvent("click");
  await page.waitForTimeout(500);
  expect(provider.calls).toHaveLength(0);
  await start.click();
  const call = await provider.next();
  expect(call.body).toContain("Juniper line 3");
  expect(call.body).not.toMatch(/Private |Granite|Quoted|pbs\.twimg\.com|<c>/);
  call.finish("Juniper summary.");
  await expect(box.getByText("main-model")).toBeVisible();
  await expect(box.getByRole("button", { name: "Ask more" })).toHaveCount(0);
  await push(page, HOME);
  await expect(box).toHaveCount(0);
  await pick(page, "Finch").click();
  await expect(box.getByText("Saved summary · main-model")).toBeVisible();
  await expect(box.getByText("Juniper summary.")).toBeVisible();
  expect(provider.calls).toHaveLength(1);

  // The same post and player node, even the same words, but a different media id.
  await page.locator("#a video").evaluate((video: HTMLVideoElement) => {
    video.poster = video.poster.replace("1/img/", "5/img/");
  });
  await pick(page, "Finch").click();
  (await provider.next()).finish("Another clip.");
  await expect(box.getByText("Another clip.")).toBeVisible();
});

test("SPA navigation rejects a mismatched post, a linkless quote and a silent player", async ({
  page,
  panelTab,
  provider,
}) => {
  await setX(panelTab, true);
  await openX(page, "https://x.com/explore");
  const height = () => page.locator("#a").evaluate((node) => node.getBoundingClientRect().height);
  const before = await height();
  await push(page, DETAIL);
  await expect(card(page)).toBeVisible();
  await push(page, `${DETAIL}9`);
  await expect(page.locator("[data-sidesloth-x]")).toHaveCount(0);
  await push(page, HOME);
  await expect(picks(page)).toHaveCount(2);
  await expect(pick(page, "Finch")).toBeInViewport();
  await expect(pick(page, "Pine")).toBeInViewport();
  expect(await height()).toBe(before);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.goBack();
  await expect(page.locator("[data-sidesloth-x]")).toHaveCount(0);
  await page.goForward();
  await expect(picks(page)).toHaveCount(2);
  await page.locator("main > article:last-child video").hover();
  await pick(page, "Oak").click();
  await expect(page.getByText("Turn on CC")).toBeVisible({ timeout: 8000 });
  await expect(card(page)).toHaveCount(0);
  expect(provider.calls).toHaveLength(0);
});

test("scrolling and recycling A do not hand its stream or chapter seek to B", async ({
  page,
  panelTab,
  provider,
}) => {
  await setX(panelTab, true);
  await openX(page, HOME);
  const box = card(page);
  await pick(page, "Finch").click();
  const a = await provider.next();
  a.write("Still Finch.");
  await page.locator("#b").evaluate((node) => node.scrollIntoView());
  await expect(page.locator("#a video")).not.toBeInViewport();
  await expect(box.getByText("Still Finch.")).toBeInViewport();
  expect(provider.calls).toHaveLength(1);
  a.finish("\n\n### Second half [2]\n- The trees.");
  await expect(box.getByText("main-model")).toBeVisible();
  await box.getByRole("tab", { name: "Chapters" }).click();
  const time = box.getByRole("button", { name: "0:40" });
  await time.click();
  await expect(page.locator("#a video")).toHaveJSProperty("currentTime", 40);
  await expect(page.locator("#a video")).toBeInViewport();
  await page.locator("#a").evaluate((node) => node.remove());
  await time.click();
  await expect(page.locator("#b video")).toHaveJSProperty("currentTime", 0);
  await expect(box.locator(`a[href="${DETAIL}"]`).first()).toBeVisible();
  await pick(page, "Pine").click();
  const b = await provider.next();
  expect(b.body).toContain("Granite line 3");
  expect(b.body).not.toMatch(/Private |Juniper|Quoted/);
  b.finish("Pine summary.");
  await expect(box.getByText("Pine summary.")).toBeVisible();
  await expect(box.getByText("Still Finch.")).toHaveCount(0);
});

test("a partial B track cannot replace A or reach the provider", async ({
  page,
  panelTab,
  provider,
}) => {
  await setX(panelTab, true);
  await openX(page, HOME);
  await pick(page, "Finch").click();
  const a = await provider.next();
  a.write("Finch result.");
  await expect(card(page).getByText("Finch result.")).toBeVisible();
  const player = page.locator("#b video");
  await player.evaluate((video: HTMLVideoElement) => {
    const track = video.textTracks[0];
    if (!track?.cues) throw new Error("Missing B cues");
    for (const cue of [...track.cues].slice(1)) track.removeCue(cue);
  });
  await pick(page, "Pine").click();
  await expect(page.getByText(/part of the captions/i)).toBeVisible({ timeout: 8000 });
  await expect(card(page).getByText("Finch result.")).toBeVisible();
  expect(provider.calls).toHaveLength(1);
  expect(a.closed()).toBe(false);

  await player.evaluate((video: HTMLVideoElement) => {
    video.textTracks[0]?.addCue(new VTTCue(20, 80, "Remaining granite."));
  });
  const [confirmation] = await Promise.all([
    page.waitForEvent("dialog").then(async (dialog) => {
      await dialog.accept();
      return dialog.message();
    }),
    pick(page, "Pine").click(),
  ]);
  expect(confirmation).toContain("@Pine");
  await expect.poll(a.closed).toBe(true);
  (await provider.next()).finish("Switched to Pine.");
  await expect(card(page).getByText("Switched to Pine.")).toBeVisible();
  await expect(card(page).getByText("Finch result.")).toHaveCount(0);
});

test.describe("shipping build", () => {
  test.use({ build: "chrome-mv3" });

  test("home links to the selected original post without reading other captions", async ({
    page,
    panelTab,
    provider,
  }) => {
    await setX(panelTab, true);
    await openX(page, HOME);
    const links = page.locator("[data-sidesloth-x=pick]").getByRole("link");
    await expect(links).toHaveCount(2);
    await expect(
      links.filter({ hasText: "Read captions" }).and(page.locator('a[href="' + DETAIL + '"]')),
    ).toHaveCount(1);
    await expect(card(page)).toHaveCount(0);
    expect(provider.calls).toHaveLength(0);
  });

  test("one hundred recycled posts and twenty site toggles leave no old entries", async ({
    page,
    panelTab,
    provider,
  }) => {
    test.setTimeout(90000);
    for (let i = 0; i < 20; i++) {
      await setX(panelTab, true);
      await openX(page, HOME);
      const entries = page.locator("[data-sidesloth-x=pick]");
      await expect(entries).toHaveCount(2);
      if (i === 0) {
        await page.evaluate(async () => {
          const article = document.querySelector("#a");
          if (!article) throw new Error("Missing article");
          const main = article.parentElement;
          if (!main) throw new Error("Missing timeline");
          const originals = Array.from(main.children);
          for (let n = 1; n <= 100; n++) {
            const next = article.cloneNode(true) as HTMLElement;
            const link = next.querySelector("a");
            const video = next.querySelector("video");
            if (!link || !video) throw new Error("Missing player");
            link.href = "/Finch/status/" + n;
            video.addTextTrack("captions", "en", "en");
            main.append(next);
            next.scrollIntoView();
            await new Promise(requestAnimationFrame);
            if (n === 1) for (const node of originals) node.remove();
            while (main.children.length > 3) main.firstElementChild?.remove();
          }
          main.lastElementChild?.scrollIntoView();
        });
        await expect(entries.locator('a[href="https://x.com/Finch/status/100"]')).toHaveCount(1);
        await expect(entries.locator('a[href*="/Pine/"]')).toHaveCount(0);
      }
      await setX(panelTab, false);
      await expect(page.locator("[data-sidesloth-x]")).toHaveCount(0);
      await push(page, DETAIL);
      await push(page, HOME);
      await page.evaluate(() => new Promise(requestAnimationFrame));
      await expect(page.locator("[data-sidesloth-x]")).toHaveCount(0);
    }
    expect(provider.calls).toHaveLength(0);
  });

  test("closing and reopening a detail keeps the card in the author rail", async ({
    page,
    panelTab,
    provider,
  }) => {
    await setX(panelTab, true);
    await openX(page, DETAIL);
    const slot = page.locator("#people + [data-sidesloth-x=card] + #trends");
    for (let i = 0; i < 3; i++) {
      await expect(slot).toBeVisible();
      await card(page)
        .getByRole("button", { name: /Summarize video/ })
        .click();
      if (i === 0) (await provider.next()).finish("On the river.");
      await expect(card(page).getByText("On the river.")).toBeVisible();
      await card(page).getByRole("button", { name: "Close", exact: true }).click();
    }
    await expect(slot).toBeVisible();
    expect(provider.calls).toHaveLength(1);
  });

  test("a narrow detail opens from the player and keeps its stream across layout changes", async ({
    page,
    panelTab,
    provider,
  }) => {
    await setX(panelTab, true);
    await page.setViewportSize({ width: 700, height: 720 });
    await openX(page, DETAIL);
    const box = card(page);
    await expect(box).toHaveCount(0);
    await pick(page, "Finch").click();
    const call = await provider.next();
    call.write("Narrow result. ".repeat(100));
    await expect(box.getByText("Narrow result.")).toBeVisible();
    expect((await box.boundingBox())?.height).toBeLessThanOrEqual(397);
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.locator("#people + [data-sidesloth-x=card]")).toBeVisible();
    call.finish("Complete.");
    await expect(box.getByText("main-model")).toBeVisible();
    await page.setViewportSize({ width: 700, height: 720 });
    await expect(box.getByText("Complete.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(box).toHaveCount(0);
    expect(provider.calls).toHaveLength(1);
  });
});
