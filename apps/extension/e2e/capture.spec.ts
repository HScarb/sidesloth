import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { clickPanel, closePanel, panelValues } from "./panel";
import { test } from "./provider";

declare const chrome: typeof browser;

test.use({ ownViewport: true });

/** The page is one green block on white, so any trace of the shade would change a color. */
async function open(page: Page, helper: Page, triggerAction: (page: Page) => Promise<void>) {
  await page.goto("https://one.test/");
  await page.evaluate(() => {
    document.body.innerHTML =
      '<div style="position:fixed;left:100px;top:80px;width:200px;height:120px;background:rgb(0,160,80)"></div>';
    document.documentElement.style.background = "#fff";
  });
  await page.bringToFront();
  const fullWidth = await page.evaluate(() => innerWidth);
  await triggerAction(page);
  await expect.poll(() => panelValues(helper, "[data-access=granted]")).toHaveLength(1);
  // The panel can render before its slide starts. Wait for the page to narrow before checking stability.
  await page.waitForFunction((width) => innerWidth < width, fullWidth);
  await page.evaluate(async () => {
    for (let same = 0, width = 0; same < 20; same++) {
      if (innerWidth !== width) same = 0;
      width = innerWidth;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
}

/** What the page has besides its own head and body. */
const shades = (page: Page) =>
  page.evaluate(() => document.documentElement.querySelectorAll(":scope > div").length);

async function start(page: Page, helper: Page) {
  await clickPanel(helper, "[data-add]");
  await clickPanel(helper, "[data-action=capture]");
  await expect.poll(() => shades(page)).toBe(1);
}

const press = (helper: Page, key: string) =>
  helper.evaluate((key) => {
    const view = chrome.extension.getViews().find((view) => view !== window) as Window | undefined;
    view?.document
      .querySelector("textarea")
      ?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  }, key);

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 4 });
  await page.mouse.up();
}

const images = (helper: Page) => panelValues(helper, "[data-file=image]");
const labels = (helper: Page) => panelValues(helper, "[data-file] [data-view]", "aria-label");

/** The colors at the corners and the middle of the picture in the panel. */
const colors = (helper: Page) =>
  helper.evaluate(async () => {
    const view = chrome.extension.getViews().find((view) => view !== window) as Window | undefined;
    const image = view?.document.querySelector<HTMLImageElement>("[data-file] img");
    if (!image) throw new Error("Missing picture");
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    const context = new OffscreenCanvas(width, height).getContext("2d");
    if (!context) throw new Error("No canvas");
    context.drawImage(image, 0, 0);
    const at = (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3);
    return {
      size: [width, height],
      corners: [at(0, 0), at(width - 1, height - 1)],
      middle: at(width >> 1, height >> 1),
    };
  });

const GREEN = [0, 160, 80];
const WHITE = [255, 255, 255];

test("the dragged area, and nothing else, becomes a picture in the message", async ({
  page,
  panelTab,
  provider,
  triggerAction,
}) => {
  await open(page, panelTab, triggerAction);
  await start(page, panelTab);
  // Too short to be meant.
  await drag(page, [50, 50], [54, 53]);
  expect(await shades(page)).toBe(1);
  // From below right to above left, 10 px around the block.
  await drag(page, [310, 210], [90, 70]);
  await expect.poll(() => images(panelTab)).toHaveLength(1);
  expect(await colors(panelTab)).toEqual({
    size: [220, 140],
    corners: [WHITE, WHITE],
    middle: GREEN,
  });
  expect(await shades(page)).toBe(0);
  expect((await labels(panelTab))[0]).toContain("220 × 140");

  await panelTab.evaluate(() => {
    const view = chrome.extension.getViews().find((view) => view !== window) as Window | undefined;
    const input = view?.document.querySelector("textarea");
    if (!input) throw new Error("Missing input");
    input.value = "What color?";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect.poll(() => panelValues(panelTab, "[data-send]:enabled")).toHaveLength(1);
  await clickPanel(panelTab, "[data-send]");
  const call = await provider.next();
  expect(call.body).toContain('"image_url":{"url":"data:image/png;base64,');
  call.finish("Green.");
  await expect.poll(() => panelValues(panelTab, "[data-message=done]")).toHaveLength(1);
});

test("Enter takes the whole view and Escape calls it off, from the page and from the panel", async ({
  page,
  panelTab,
  provider,
  triggerAction,
}) => {
  await open(page, panelTab, triggerAction);
  const view = await page.evaluate(() => [innerWidth, innerHeight]);
  await start(page, panelTab);
  await page.keyboard.press("Escape");
  await expect.poll(() => shades(page)).toBe(0);
  await expect.poll(() => panelValues(panelTab, "[data-cancel-capture]")).toEqual([]);
  await start(page, panelTab);
  await press(panelTab, "Escape");
  await expect.poll(() => shades(page)).toBe(0);
  expect(await images(panelTab)).toEqual([]);

  await start(page, panelTab);
  await page.keyboard.press("Enter");
  await expect.poll(() => images(panelTab)).toHaveLength(1);
  expect((await colors(panelTab)).size).toEqual(view);
  await start(page, panelTab);
  await press(panelTab, "Enter");
  await expect.poll(() => images(panelTab)).toHaveLength(2);
  expect(await shades(page)).toBe(0);
  expect(provider.calls).toHaveLength(0);
});

test("a page's script cannot choose for the reader; leaving the page ends it without a trace", async ({
  page,
  panelTab,
  provider,
  triggerAction,
}) => {
  await open(page, panelTab, triggerAction);
  await start(page, panelTab);
  await page.evaluate(() => {
    const host = document.documentElement.querySelector(":scope > div");
    if (host?.shadowRoot) throw new Error("The page can reach the shade");
    const options = { bubbles: true, composed: true, clientX: 10, clientY: 10, pointerId: 1 };
    for (const type of ["pointerdown", "pointermove", "pointerup"])
      host?.dispatchEvent(new PointerEvent(type, options));
    dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  });
  expect(await shades(page)).toBe(1);

  await panelTab.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://one.test/" });
    await chrome.tabs.create({ windowId: tab?.windowId, url: "https://two.test/" });
  });
  await expect.poll(() => shades(page)).toBe(0);
  await page.bringToFront();
  await expect.poll(() => panelValues(panelTab, "[data-page-title]")).toEqual(["one.test"]);
  await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);

  await start(page, panelTab);
  await page.reload();
  await expect.poll(() => panelValues(panelTab, "[data-cancel-capture]")).toEqual([]);
  await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
  await start(page, panelTab);
  await closePanel(panelTab);
  await expect.poll(() => shades(page)).toBe(0);
  expect(provider.calls).toHaveLength(0);
});
