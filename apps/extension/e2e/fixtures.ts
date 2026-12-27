import { readFileSync } from "node:fs";
import { test as base, chromium, expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";

declare const chrome: typeof browser;

type Fixtures = {
  build: "chrome-mv3" | "chrome-mv3-e2e";
  /** The window's real size, for what the browser itself photographs. */
  ownViewport: boolean;
  unexpected: string[];
  extensionId: string;
  panelTab: Page;
  triggerAction(page: Page): Promise<void>;
};

export const test = base.extend<Fixtures>({
  build: "chrome-mv3",
  ownViewport: false,
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads fixture dependencies from the destructuring pattern.
  unexpected: async ({}, use) => {
    const urls: string[] = [];
    await use(urls);
    expect(urls).toEqual([]);
  },
  context: async ({ build, ownViewport, unexpected }, use, info) => {
    const path = `${info.config.rootDir}/apps/extension/.output/${build}`;
    const context = await chromium.launchPersistentContext("", {
      channel: process.env.SIDESLOTH_E2E_EDGE === "1" ? "msedge" : "chromium",
      ...(ownViewport && { viewport: null }),
      args: [
        `--disable-extensions-except=${path}`,
        `--load-extension=${path}`,
        "--enable-unsafe-extension-debugging",
        "--no-proxy-server",
        ...(ownViewport ? ["--window-size=1280,900"] : []),
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      ],
    });
    const requests: string[] = [];
    const errors: string[] = [];
    try {
      context.on("request", (request) => requests.push(request.url()));
      context.on("weberror", (error) => errors.push(error.error().message));
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.protocol === "chrome-extension:") return route.continue();
        if (url.hostname === "fixture.test") {
          const name = url.pathname.slice(1);
          if (/^[a-z0-9-]+$/.test(name)) {
            return route.fulfill({
              contentType: "text/html; charset=utf-8",
              body: readFileSync(`${info.config.rootDir}/bench/fixtures/pages/${name}.html`),
            });
          }
        }
        if (["https://one.test/", "https://two.test/", "https://three.test/"].includes(url.href)) {
          return route.fulfill({
            contentType: "text/html",
            body: `<title>${url.hostname}</title><main>Local page</main>`,
          });
        }
        unexpected.push(url.href);
        await route.abort();
      });
      await use(context);
    } finally {
      await context.close();
      await info.attach("requests", { body: requests.join("\n"), contentType: "text/plain" });
      expect(errors).toEqual([]);
    }
  },
  extensionId: async ({ context }, use) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    await use(new URL(worker.url()).hostname);
  },
  panelTab: async ({ context, extensionId }, use) => {
    const worker = context.serviceWorkers()[0];
    if (!worker) throw new Error("Missing extension worker");
    const url = `chrome-extension://${extensionId}/sidepanel.html`;
    const opened = context.waitForEvent("page");
    await worker.evaluate((url) => chrome.windows.create({ url }), url);
    const panel = await opened;
    await panel.waitForURL(url);
    await use(panel);
  },
  triggerAction: async ({ context, extensionId }, use) => {
    const browser = context.browser();
    if (!browser) throw new Error("Missing Chromium instance");
    const session = await browser.newBrowserCDPSession();
    await use(async (page) => {
      const { targetInfos } = await session.send("Target.getTargets", {
        filter: [{ type: "tab" }],
      });
      const tab = targetInfos.find((target) => target.url === page.url());
      if (!tab) throw new Error(`Missing tab ${page.url()}`);
      await session.send("Extensions.triggerAction", { id: extensionId, targetId: tab.targetId });
    });
    await session.detach();
  },
});
