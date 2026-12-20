// Loads a built extension into Playwright's Chromium with a fresh profile,
// serves the fixture pages locally and refuses every other request.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, type CDPSession, chromium, type Page } from "@playwright/test";

export const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

export type Launched = {
  context: BrowserContext;
  extensionId: string;
  cdp: CDPSession;
  outside: string[];
  panelUrl: string;
  /** Epoch milliseconds just before dispatch, comparable to a panel's timeOrigin. */
  triggerAction(page: Page): Promise<number>;
  close(): Promise<void>;
};

export async function launch(build: string, provider?: string): Promise<Launched> {
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    args: [
      `--disable-extensions-except=${build}`,
      `--load-extension=${build}`,
      "--enable-unsafe-extension-debugging",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  });
  const outside: string[] = [];
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === "chrome-extension:" || url.href === provider) return route.continue();
    if (url.hostname === "fixture.test" && /^\/[a-z0-9-]+$/.test(url.pathname)) {
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: readFileSync(join(root, "bench/fixtures/pages", `${url.pathname.slice(1)}.html`)),
      });
    }
    outside.push(url.href);
    return route.abort();
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const extensionId = new URL(worker.url()).hostname;
  const browser = context.browser();
  if (!browser) throw new Error("missing browser");
  const cdp = await browser.newBrowserCDPSession();
  return {
    context,
    extensionId,
    cdp,
    outside,
    panelUrl: `chrome-extension://${extensionId}/sidepanel.html`,
    async triggerAction(page) {
      const { targetInfos } = await cdp.send("Target.getTargets", { filter: [{ type: "tab" }] });
      const tab = targetInfos.find((info) => info.url === page.url());
      if (!tab) throw new Error(`missing tab ${page.url()}`);
      const start = performance.timeOrigin + performance.now();
      await cdp.send("Extensions.triggerAction", { id: extensionId, targetId: tab.targetId });
      return start;
    },
    async close() {
      await cdp.detach().catch(() => undefined);
      await context.close();
    },
  };
}
