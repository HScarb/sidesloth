import { join } from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test as base } from "../provider";

declare const chrome: typeof browser;

// Use the real Network panel, not a mock of getHAR. Set SIDESLOTH_NETWORK_BROWSER to
// chrome or msedge to repeat against a locally installed browser with a fresh profile.
const test = base.extend({
  build: "chrome-mv3",
  context: async ({ build, unexpected }, use, info) => {
    info.slow();
    const channel = process.env.SIDESLOTH_NETWORK_BROWSER ?? "chromium";
    const context = await chromium.launchPersistentContext("", {
      channel,
      headless: channel === "chromium",
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--enable-unsafe-extension-debugging",
        "--no-proxy-server",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      ],
    });
    try {
      const browser = context.browser();
      if (!browser) throw Error("No browser");
      const session = await browser.newBrowserCDPSession();
      await session.send("Extensions.loadUnpacked", {
        path: join(info.config.rootDir, "apps/extension/.output", build),
      });
      await session.detach();
      const errors: string[] = [];
      context.on("weberror", (e) => errors.push(e.error().message));
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.protocol === "chrome-extension:") return route.continue();
        if (url.hostname === "one.test" || url.hostname === "two.test") {
          return route.fulfill({
            contentType: "text/html",
            headers: { "access-control-allow-origin": "*" },
            body: url.pathname === "/" ? "Local gallery" : "PRIVATE_RESPONSE",
          });
        }
        unexpected.push(url.origin);
        return route.abort();
      });
      await use(context);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  },
  panelTab: async ({ context, extensionId }, use) => {
    const panel = await context.newPage();
    await panel.setViewportSize({ width: 592, height: 760 });
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await use(panel);
  },
});

async function devtools(page: Page) {
  const browser = page.context().browser();
  if (!browser) throw Error("Missing browser");
  const session = await browser.newBrowserCDPSession();
  const { targetInfos } = await session.send("Target.getTargets");
  const target = targetInfos.find((t) => t.type === "page" && t.url === page.url());
  if (!target) throw Error("Missing inspected page");
  const tools = await session.send("Target.openDevTools", {
    targetId: target.targetId,
    panelId: "network",
  });
  return async () => {
    await session.send("Target.closeTarget", { targetId: tools.targetId });
    await session.detach();
  };
}

async function openNetwork(panel: Page, page: Page) {
  await page.goto("https://one.test/");
  await page.bringToFront();
  await panel.locator("[data-record]").click();
  await panel.locator("[data-network-open]").click();
  await expect(panel.locator('[data-network-error="network_offline"]')).toBeVisible();
  const close = await devtools(page);
  const retry = panel.locator("[data-network-retry]");
  await expect
    .poll(
      async () => {
        if (await retry.isVisible()) await retry.click();
        return panel.locator("[data-network-read]").isVisible();
      },
      { timeout: 15000 },
    )
    .toBe(true);
  await page.evaluate(async () => {
    for (let n = 1; n <= 15; n++) {
      const origin = n === 2 ? "https://two.test" : "";
      await (await fetch(`${origin}/gallery?page=${n}&limit=4&token=PRIVATE_TOKEN`)).text();
    }
  });
  await panel.locator("[data-network-read]").click();
  await expect(panel.locator("[data-request]")).toHaveCount(12);
  await expect(panel.locator("[data-request]").nth(1)).toContainText("two.test");
  await expect(panel.locator("[data-network-panel]")).not.toContainText("PRIVATE");
  return close;
}

// Native panels, unlike tabs showing the same extension URL, may have no sender.documentId.
test("the native side panel can reference requests from before it opened and send once", async ({
  panelTab: helper,
  page,
  provider,
}) => {
  await page.goto("https://one.test/");
  await page.bringToFront();
  const close = await devtools(page);
  await expect
    .poll(() =>
      helper.evaluate(
        async () =>
          (await chrome.runtime.getContexts({ contextTypes: ["DEVELOPER_TOOLS"] })).length,
      ),
    )
    .toBe(1);
  await page.evaluate(async () => {
    for (const n of [1, 2]) await (await fetch(`/before-panel?page=${n}`)).text();
  });
  await helper.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://one.test/*" });
    if (!tab?.id) throw Error("Missing inspected tab");
    await chrome.sidePanel.open({ tabId: tab.id });
  });
  const action = (selector: string, click = false) =>
    helper.evaluate(
      ({ selector, click }) => {
        const panel = (chrome.extension.getViews() as Window[]).find(
          (v) => v !== window && v.location.pathname === "/sidepanel.html",
        );
        const control = panel?.document.querySelector<HTMLButtonElement>(selector);
        if (!control || control.disabled) return null;
        if (click) control.click();
        return control.textContent;
      },
      { selector, click },
    );
  const click = async (selector: string) => {
    await expect.poll(() => action(selector), { message: selector }).not.toBeNull();
    await action(selector, true);
  };
  await click("[data-record]");
  await click("[data-network-open]");
  await click("[data-network-read]");
  await click('[data-request="1"]');
  await expect.poll(() => action("[data-request-detail]")).toContain("before-panel?page=2");
  await click("[data-share-recording]");
  await expect.poll(() => action("[data-draft-preview]")).toContain("R2 ");
  await helper.evaluate(() => {
    const panel = (chrome.extension.getViews() as Window[]).find(
      (v) => v !== window && v.location.pathname === "/sidepanel.html",
    );
    const input = panel?.document.querySelector("textarea");
    if (!input) throw Error("Missing native panel");
    input.value = "Which request?";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("[data-send]");
  const call = await provider.next();
  expect(call.body).toContain("/before-panel");
  call.finish("Second.");
  await expect.poll(() => action("[data-message=done]")).toContain("Second.");
  expect(provider.calls).toHaveLength(1);
  await close();
});

test("Network is inspectable offline without a model and refresh does not reload the page", async ({
  panelTab: panel,
  page,
}) => {
  const close = await openNetwork(panel, page);
  await expect(panel.locator("[data-share-request]")).toHaveCount(0);
  await panel.locator('[data-request="2"]').click();
  await expect(panel.locator("[data-request-detail]")).toContainText("page=3");
  await panel.locator("[data-detail-close]").click();
  const start = await page.evaluate(async () => {
    await (await fetch("/more")).text();
    return performance.timeOrigin;
  });
  await expect(panel.locator("[data-network-panel]")).toContainText("1–12 / 15");
  await panel.locator("[data-network-refresh]").click();
  await expect(panel.locator("[data-network-panel]")).toContainText("1–12 / 16");
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
  await close();
  await expect(panel.locator("[data-request]")).toHaveCount(0);
});

for (const mode of ["qa", "agent"] as const) {
  test(`${mode} sends just the checked Network row once, not the open detail`, async ({
    panelTab: panel,
    page,
    provider,
  }) => {
    if (mode === "agent") {
      await panel.locator("[data-mode-menu]").click();
      await panel.locator("[data-mode=agent]").click();
    }
    await panel.locator("textarea").fill("Which page?");
    const close = await openNetwork(panel, page);
    const shot = (name: string) =>
      panel.screenshot({ path: test.info().outputPath(`${name}.png`), animations: "disabled" });
    if (mode === "qa") await shot("network-list");
    await panel.locator('[data-request="0"]').click();
    await expect(panel.locator("[data-share-request]:checked")).toHaveCount(0);
    if (mode === "qa") {
      await shot("network-detail");
      for (const width of [543, 451, 450, 320, 592]) {
        await panel.setViewportSize({ width, height: 760 });
        await expect(panel.locator('[data-request="1"]')).toBeVisible({ visible: width > 450 });
        await expect(panel.locator("[data-request-detail]")).toBeVisible();
        expect(
          await panel
            .locator("[data-network-panel]")
            .evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        if (width === 320) await shot("network-narrow");
      }
    }
    await panel.locator('[data-share-request="1"]').check();
    await panel.locator("[data-network-refresh]").click();
    await panel.locator("[data-network-cancel]").click();
    await expect(panel.locator('[data-share-request="1"]')).toBeChecked();
    await panel.locator("[data-record-preview]").click();
    await panel.locator('[data-network-field="query"]').check();
    const preview = await panel.locator("[data-share-preview]").innerText();
    expect(preview).toMatch(/^R2 .*two\.test.*page=2/);
    expect(preview).not.toMatch(/PRIVATE|R1 |\n/);
    await panel.locator("[data-preview-add]").click();
    await expect(panel.locator("[data-draft-preview]")).toHaveText(preview);
    await panel.locator("textarea").press("Enter");
    await expect(panel.locator("textarea")).toHaveValue("Which page?");
    expect(provider.calls).toHaveLength(0);
    await panel.locator("[data-send]").click();
    const call = await provider.next();
    expect(call.body).toContain(JSON.stringify(preview).slice(1, -1));
    expect(call.body).not.toContain("PRIVATE");
    call.finish("Two.");
    await expect(panel.locator("[data-message=done]")).toHaveCount(1);
    await expect(panel.locator("[data-record-draft]")).toHaveCount(0);
    await panel.locator("textarea").fill("Again?");
    await panel.locator("[data-send]").click();
    const next = await provider.next();
    expect(next.body).not.toMatch(/two\.test|PRIVATE|page=2/);
    next.finish("Done.");
    await expect(panel.locator("[data-message=done]")).toHaveCount(2);
    expect(provider.calls).toHaveLength(2);
    await close();
  });
}

test("closing DevTools removes unsent evidence without clearing the question", async ({
  panelTab: panel,
  page,
  provider,
}) => {
  const close = await openNetwork(panel, page);
  await panel.locator('[data-request="0"]').click();
  await panel.locator("[data-share-recording]").click();
  await expect(panel.locator("[data-draft-preview]")).toContainText("R1 ");
  await panel.locator("textarea").fill("Keep this");
  await close();
  await expect(panel.locator("[data-draft-preview]")).toHaveCount(0);
  await expect(panel.locator("textarea")).toHaveValue("Keep this");
  await expect(panel.locator("[data-send]")).toBeDisabled();
  expect(provider.calls).toHaveLength(0);
});
