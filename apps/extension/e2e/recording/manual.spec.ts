import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, expect, type Page, test } from "@playwright/test";
import type { browser } from "wxt/browser";
import { clickPanel, closePanel, panelValues } from "../panel";
import { gallery } from "./gallery";

declare const chrome: typeof browser;

async function list(page: Page, number: number) {
  await page.evaluate(async (n) => {
    const response = await fetch("/api/list?sort=asc&search=PRIVATE", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ page: n, pageSize: 20, category: "mountains", password: "PRIVATE" }),
    });
    await response.json();
  }, number);
}

test("first launch records and exports without a restart or a model", async () => {
  test.slow();
  const info = test.info();
  const site = await gallery();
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
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      ],
    });
    try {
      context.on("weberror", (error) => errors.push(error.error().message));
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.protocol === "chrome-extension:" || url.origin === site.origin)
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
      const text = readFileSync(await (await download).path(), "utf8");
      expect(text).not.toMatch(/PRIVATE|password|requestHeaders|responseHeaders|schema/);
      expect(JSON.parse(text)).toMatchObject({
        origin: site.origin,
        reason: "stopped",
        rows: [1, 2].map((n) => ({
          path: "/api/list",
          status: 200,
          body: { page: n, pageSize: 20 },
          query: { sort: "asc" },
        })),
      });
      await panel.locator("[data-record-close]").click();
      await page.bringToFront();
      async function openNative() {
        await panel.evaluate(async (url) => {
          const [tab] = await chrome.tabs.query({ url });
          if (!tab?.id) throw new Error("Missing gallery");
          await chrome.sidePanel.open({ tabId: tab.id });
        }, page.url());
        await expect.poll(() => panelValues(panel, "[data-record]")).toHaveLength(1);
        await clickPanel(panel, "[data-record]");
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
      await page.goto(`${site.origin}/next`);
      await expect.poll(() => panelValues(panel, "[data-record-result=changed]")).toHaveLength(1);
      expect(await worker.evaluate(() => chrome.webRequest.onBeforeRequest.hasListeners())).toBe(
        false,
      );
      await list(page, 2);
      expect(await panelValues(panel, "[data-request]")).toHaveLength(1);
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
    await site.close();
  }
});
