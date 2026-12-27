import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, expect, type Page, test } from "@playwright/test";
import type { browser } from "wxt/browser";
import { clickPanel, closePanel, panelValues } from "../panel";
import { gallery, list, listRequest } from "./gallery";

declare const chrome: typeof browser;

async function follow(page: Page, url: string) {
  await page.evaluate((href) => {
    const link = document.createElement("a");
    link.href = href;
    link.textContent = "Next";
    document.body.append(link);
  }, url);
  await page.getByRole("link", { name: "Next" }).click();
  await expect(page).toHaveURL(url);
}

type Site = Awaited<ReturnType<typeof gallery>>;

async function recordAcrossPages(panel: Page, second: Page, site: Site, b: string, other: Site) {
  const a = site.origin;
  const c = other.origin; // Same host as A, same port as B.
  const page = await panel.context().newPage();
  const live = panel.locator("[data-record-live]");
  const ready = (origin: string, count: number) =>
    expect(panel.locator("[data-record-live]:not([data-record-switching])")).toContainText(
      `· ${count} · ${origin}`,
    );
  async function record(origin: string, n: number) {
    await ready(origin, n - 1);
    await list(page, n);
    await ready(origin, n);
  }

  // Hold the new document open so a fast local load cannot hide the transition.
  async function switching(navigate: () => Promise<unknown>) {
    const { promise, resolve } = Promise.withResolvers<void>();
    await page.route(
      `${a}/hold`,
      async (route) => {
        await promise;
        await route.fulfill({ status: 204 });
      },
      { times: 1 },
    );
    const navigation = navigate();
    try {
      await expect(live).toHaveAttribute("data-record-switching");
      await expect(live).toContainText(/Switching pages|切换页面/);
      await expect(live).not.toContainText(a);
    } finally {
      resolve();
      await navigation;
    }
  }

  await page.goto(`${a}/start`);
  await page.bringToFront();
  await panel.locator("[data-record]").click();
  await panel.locator("[data-record-new]").click();
  await panel.locator("[data-reload]").uncheck();
  await panel.locator("[data-record-start]").click();
  await record(a, 1);
  await switching(() => follow(page, `${a}/next`));
  await record(a, 2);
  await switching(() => page.reload());
  await record(a, 3);
  await page.evaluate(() => history.pushState(null, "", "/spa"));
  await expect(page).toHaveURL(`${a}/spa`);
  await record(a, 4);

  await page.evaluate(async (url) => (await fetch(url)).json(), `${c}/api/list?page=91`);
  expect(other.hits).toContain("/api/list?page=91");
  await follow(page, `${b}/remote`);
  await ready(b, 4);
  await second.goto(`${b}/second`);
  await second.bringToFront();
  await list(second, 92);
  await page.evaluate(async (url) => (await fetch(url)).json(), `${a}/api/list?page=93`);
  expect(site.hits).toContain("/api/list?page=93");
  await record(b, 5);
  await page.bringToFront();
  await follow(page, `${a}/return`);
  await record(a, 6);
  await follow(page, `${c}/alternate`);
  await record(c, 7);
  // Go back twice without waiting for the intermediate A binding.
  await page.goBack();
  expect(page.url()).toBe(`${a}/return`);
  await page.goBack();
  await record(b, 8);

  await panel.bringToFront();
  await panel.locator("[data-record]").click();
  await expect(panel.locator("[data-record-result=stopped]")).toBeVisible();
  await expect(panel.locator("[data-request]")).toHaveCount(8);
  await page.close();
  await panel.reload();
  await panel.locator("[data-history]").click();
  await panel.locator("[data-history-recordings]").click();
  const saved = panel.locator("[data-open-recording]");
  await expect(saved).toHaveCount(2); // The original two-request recording and this one.
  await saved.first().click();
  await expect(panel.locator("[data-record-result=stopped]")).toBeVisible();
  await expect(panel.locator("[data-request]")).toHaveCount(8);
  const requests = panel.locator("[data-request]");
  await expect(panel.locator("[data-endpoint], [data-request-detail]")).toHaveCount(0);
  await expect(requests.filter({ hasText: a })).toHaveCount(5);
  await expect(requests.filter({ hasText: b })).toHaveCount(2);
  await expect(requests.filter({ hasText: c })).toHaveCount(1);
  await panel.locator('[data-request="4"]').click();
  await expect(panel.locator("[data-request-detail]")).toContainText(b);
  await expect(panel.locator("[data-changes]")).not.toContainText("page:");
  await panel.locator("[data-detail-next]").click();
  await expect(panel.locator("[data-changes]")).toContainText(/page.*4.*6/);
  await panel.locator("[data-detail-close]").click();
  await panel.locator('[data-request="7"]').click();
  await expect(panel.locator("[data-changes]")).toContainText(/page.*5.*8/);

  const download = panel.waitForEvent("download");
  await panel.locator("[data-record-export]").click();
  await panel.locator("[data-confirm-export]").click();
  const text = readFileSync(await (await download).path(), "utf8");
  expect(text).not.toMatch(/PRIVATE|\/(start|next|spa|remote|return|alternate)/);
  const result = JSON.parse(text) as { rows: { origin?: string }[] };
  const origins = [undefined, undefined, undefined, undefined, b, undefined, c, b];
  expect(result.rows.map((row) => row.origin)).toEqual(origins);
  expect(result).toMatchObject({
    origin: a,
    reason: "stopped",
    rows: origins.map((_, i) => ({ ...listRequest(i + 1), format: 2, status: 200 })),
  });
}

test("first launch records and exports without a restart or a model", async () => {
  test.slow();
  const info = test.info();
  const site = await gallery();
  const other = await gallery();
  const localhost = other.origin.replace("127.0.0.1", "localhost");
  const allowed = new Set([site.origin, other.origin, localhost]);
  const extension = join(info.config.rootDir, "apps/extension/.output/chrome-mv3");
  const unexpected: string[] = [];
  const errors: string[] = [];
  try {
    const context = await chromium.launchPersistentContext("", {
      channel: process.env.SIDESLOTH_RECORDING_EDGE === "1" ? "msedge" : "chromium",
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        "--no-proxy-server",
        "--host-resolver-rules=MAP localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      ],
    });
    try {
      context.on("weberror", (error) => errors.push(error.error().message));
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.protocol === "chrome-extension:" || allowed.has(url.origin))
          return route.continue();
        unexpected.push(url.origin);
        return route.abort();
      });
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
      const panel = await context.newPage();
      await panel.goto(new URL("sidepanel.html", worker.url()).href);
      const page = await context.newPage();
      await page.goto(`${site.origin}/gallery`);
      await page.bringToFront();
      await panel.setViewportSize({ width: 320, height: 720 });
      await panel.locator("[data-record]").click();
      await panel.locator("[data-record-new]").click();
      await expect(panel.locator("[data-record-start]")).toBeVisible();
      expect(
        await panel.evaluate(() => chrome.permissions.contains({ permissions: ["webRequest"] })),
      ).toBe(true);
      expect(await worker.evaluate(() => chrome.webRequest.onBeforeRequest.hasListeners())).toBe(
        false,
      );
      expect(site.hits.filter((url) => url === "/gallery")).toHaveLength(1);
      await expect(panel.locator("[data-reload]")).toBeChecked();
      await panel.locator("[data-record-start]").click();
      await expect(panel.locator("[data-record-live]")).toBeVisible();
      expect(site.hits.filter((url) => url === "/gallery")).toHaveLength(2);
      await list(page, 1);
      const second = await page.context().newPage();
      await second.goto(`${site.origin}/second`);
      await list(second, 3);
      await list(page, 2);
      await expect(panel.locator("[data-record-live]")).toContainText("· 2 ·");
      await panel.bringToFront();
      await panel.locator("[data-record]").click();
      await expect(panel.locator("[data-record-result=stopped]")).toBeVisible();
      await expect(panel.locator("[data-request]")).toHaveCount(2);
      await panel.locator('[data-request="1"]').click();
      await expect(panel.locator("[data-changes]")).toContainText(/page.*1.*2/);
      await expect(panel.locator("[data-changes]")).not.toContainText("pageSize");
      await expect(panel.locator("[data-record-result]")).not.toContainText("PRIVATE");
      const download = panel.waitForEvent("download");
      await panel.locator("[data-record-export]").click();
      await panel.locator("[data-confirm-export]").click();
      const text = readFileSync(await (await download).path(), "utf8");
      expect(text).not.toMatch(/PRIVATE|requestHeaders|responseHeaders|schema/);
      expect(JSON.parse(text)).toMatchObject({
        origin: site.origin,
        reason: "stopped",
        rows: [1, 2].map((n) => ({ ...listRequest(n), format: 2, status: 200 })),
      });
      await panel.locator("[data-record-close]").click();
      await test.step("follow only the original tab across pages and archive once", async () => {
        await recordAcrossPages(panel, second, site, localhost, other);
      });
      await page.bringToFront();
      async function openNative() {
        await panel.evaluate(async (url) => {
          const [tab] = await chrome.tabs.query({ url });
          if (!tab?.id) throw new Error("Missing gallery");
          await chrome.sidePanel.open({ tabId: tab.id });
        }, page.url());
        await expect.poll(() => panelValues(panel, "[data-record]")).toHaveLength(1);
        await clickPanel(panel, "[data-record]");
        await clickPanel(panel, "[data-record-new]");
        await expect.poll(() => panelValues(panel, "[data-record-start]")).toHaveLength(1);
      }
      await openNative();
      await clickPanel(panel, "[data-reload]");
      await clickPanel(panel, "[data-record-start]");
      await expect.poll(() => panelValues(panel, "[data-record-live]")).toHaveLength(1);
      await closePanel(panel);
      await expect
        .poll(() => worker.evaluate(() => chrome.webRequest.onBeforeRequest.hasListeners()))
        .toBe(false);
      await openNative();
      await clickPanel(panel, "[data-preset=detailed]");
      await expect.poll(() => panelValues(panel, "[data-record-start]:enabled")).toHaveLength(1);
      expect(await panelValues(panel, "[data-schema-consent]")).toEqual([]);
      await clickPanel(panel, "[data-reload]");
      await clickPanel(panel, "[data-record-start]");
      await expect.poll(() => panelValues(panel, "[data-record-live]")).toHaveLength(1);
      await list(page, 1);
      await expect
        .poll(() => panelValues(panel, "[data-record-live]"))
        .toEqual([expect.stringContaining("· 1 ·")]);
      await page.goto(`${site.origin}/login`);
      await expect
        .poll(() => panelValues(panel, "[data-record-live]:not([data-record-switching])"))
        .toEqual([expect.stringContaining("· 1 ·")]);
      await list(page, 2);
      await expect
        .poll(() => panelValues(panel, "[data-record-live]"))
        .toEqual([expect.stringContaining("· 2 ·")]);
      await clickPanel(panel, "[data-record]");
      await expect.poll(() => panelValues(panel, "[data-record-result=stopped]")).toHaveLength(1);
      expect(await worker.evaluate(() => chrome.webRequest.onBeforeRequest.hasListeners())).toBe(
        false,
      );
      await list(page, 3);
      expect(await panelValues(panel, "[data-request]")).toHaveLength(2);
      expect(await panelValues(panel, "[data-request-detail]")).toEqual([]);
      await clickPanel(panel, '[data-request="0"]');
      await clickPanel(panel, '[data-record-tab="headers"]');
      expect(await panelValues(panel, "[data-request-detail]")).toEqual([
        expect.stringContaining("application/json"),
      ]);
      expect(site.hits.filter((url) => url === "/gallery")).toHaveLength(2);
      await closePanel(panel);
    } finally {
      await context.close();
    }
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await Promise.all([site.close(), other.close()]);
  }
});
