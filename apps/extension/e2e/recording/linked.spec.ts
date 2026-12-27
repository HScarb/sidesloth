import { join } from "node:path";
import { type BrowserContext, chromium, expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { refIn, stopWorker } from "../actions/site";
import { test as base } from "../provider";
import { gallery } from "./gallery";

declare const chrome: typeof browser;

// Keep the panel in the same window as the active gallery tab, including on reopen.
async function openPanel(context: BrowserContext) {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const panel = await context.newPage();
  await panel.goto(new URL("sidepanel.html", worker.url()).href);
  return panel;
}

const test = base.extend<{ site: Awaited<ReturnType<typeof gallery>> }>({
  build: "chrome-mv3",
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture dependencies.
  site: async ({}, use) => {
    const site = await gallery();
    try {
      await use(site);
    } finally {
      await site.close();
    }
  },
  context: async ({ build, site, unexpected }, use, info) => {
    info.slow();
    const extension = join(info.config.rootDir, "apps/extension/.output", build);
    const errors: string[] = [];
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
      // The provider fixture adds its own exact loopback origin.
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.protocol === "chrome-extension:" || url.origin === site.origin)
          return route.continue();
        unexpected.push(url.origin);
        return route.abort();
      });
      await use(context);
    } finally {
      await context.close();
    }
    expect(errors).toEqual([]);
  },
  panelTab: async ({ context }, use) => use(await openPanel(context)),
});

async function openSaved(panel: Page) {
  await panel.locator("[data-history]").click();
  await panel.locator("[data-history-recordings]").click();
  await panel.locator("[data-open-recording]").click();
  await expect(panel.locator("[data-record-result=stopped]")).toBeVisible();
}

function evidence(body: string) {
  const { messages } = JSON.parse(body) as { messages: { role: string; content: unknown }[] };
  return messages.flatMap(({ role, content }) => {
    if (role !== "user" || typeof content !== "string") return [];
    return /^<recording>\n(.+)\n<\/recording>$/s.exec(content)?.slice(1) ?? [];
  });
}

test("manual history sends only the previewed request, once", async ({
  site,
  panelTab: panel,
  provider,
  page,
}) => {
  await page.goto(`${site.origin}/catalog`);
  await page.bringToFront();
  await panel.locator("[data-record]").click();
  await panel.locator("[data-reload]").uncheck();
  await panel.locator("[data-record-start]").click();
  await expect(panel.locator("[data-record-live]")).toBeVisible();
  await page.evaluate(async () => {
    await (await fetch("/api/filters?page=41")).json();
    const list = await fetch("/api/list?sort=asc&search=PRIVATE", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ page: 2, password: "PRIVATE" }),
    });
    await list.json();
  });
  await expect(panel.locator("[data-record-live]")).toContainText("· 2 ·");
  await panel.locator("[data-record]").click();
  await expect(panel.locator("[data-record-result=stopped]")).toBeVisible();
  await panel.locator("[data-record-close]").click();
  await expect(panel.locator("[data-record-remove]")).toBeVisible();
  await panel.reload(); // Lose both the in-memory result and its draft reference.
  await openSaved(panel);
  await expect(panel.locator("[data-request]")).toHaveCount(2);
  await panel.locator('[data-share-request="1"]').check();
  const preview = await panel.locator("[data-share-preview]").innerText();
  expect(preview).toMatch(/^R2 /);
  expect(JSON.parse(preview.slice(3))).toMatchObject({
    method: "POST",
    path: "/api/list",
    status: 200,
    query: { sort: "asc" },
    body: { page: 2 },
  });
  expect(preview).not.toMatch(/password|search|requestHeaders|responseHeaders/);
  await panel.locator("[data-share-recording]").click();
  await expect(panel.locator("[data-record-draft]")).toContainText("E2E");
  await panel.locator("textarea").fill("Which page?");
  expect(provider.calls).toHaveLength(0);
  await panel.locator("[data-send]").click();
  const first = await provider.next();
  expect(evidence(first.body)).toEqual([preview]);
  expect(first.body).not.toMatch(/PRIVATE|\/api\/filters|Local gallery/);
  expect(first.body).not.toContain(site.origin);
  first.finish("Two.");
  await expect(panel.locator("[data-message=done]")).toHaveCount(1);
  await panel.locator("[data-detach]").click();
  await panel.locator("textarea").fill("What did I ask?");
  await panel.locator("[data-send]").click();
  const followUp = await provider.next();
  expect(followUp.body).toContain("Which page?");
  expect(followUp.body).not.toMatch(/PRIVATE|\/api\/(filters|list)/);
  expect(evidence(followUp.body)).toEqual([]);
  followUp.finish("The page number.");
  await expect(panel.locator("[data-message=done]")).toHaveCount(2);
});

test("Agent records one approved action across panel close and approval pause", async ({
  site,
  panelTab,
  provider,
  page,
  context,
}) => {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const button = document.createElement("button");
      button.textContent = "Submit";
      // Keep this fixture request inside the click, even on a slow test machine.
      button.onclick = () => {
        const request = new XMLHttpRequest();
        request.open("GET", "/api/list?page=3&search=PRIVATE", false);
        request.send();
      };
      document.body.append(button);
    });
  });
  await page.goto(`${site.origin}/catalog`);
  await page.bringToFront();
  await expect(panelTab.locator("[data-access=granted]")).toBeVisible();
  await panelTab.locator("[data-suggestion=agent]").click();
  const first = await provider.next();
  expect(first.body).toContain('"name":"request_recording"');
  first.tool("request_recording", {});
  await panelTab.locator("[data-allow=recording]").click();
  await expect(panelTab.locator("[data-record-recipient]")).toContainText("E2E");
  await expect(panelTab.locator("[data-reload]")).toBeChecked();
  expect(site.hits).toEqual(["/catalog"]);
  await panelTab.locator("[data-record-start]").click();
  const ready = await provider.next();
  expect(site.hits).toEqual(["/catalog", "/catalog"]);
  await panelTab.close();
  const worker = context.serviceWorkers()[0];
  if (!worker) throw new Error("Missing extension worker");
  const badge = () => worker.evaluate(() => chrome.action.getBadgeText({}));
  await expect.poll(badge).toBe("REC");
  ready.tool("snapshot", {});
  const seen = await provider.next();
  seen.tool("act", { steps: [{ do: "click", ref: refIn(seen.body, "Submit") }] });
  await expect.poll(badge).toBe("Ⅱ");
  const panel = await openPanel(context);
  await page.bringToFront();
  const allow = panel.locator("[data-allow=write]");
  await expect(allow).toBeVisible();
  await expect(panel.locator("[data-record-agent-stop]")).toBeVisible();
  await page.evaluate(async () => (await fetch("/api/filters?page=41")).json());
  expect(site.hits.filter((url) => url.startsWith("/api/list"))).toHaveLength(0);
  await allow.click();
  const result = await provider.next();
  const rows = evidence(result.body);
  expect(rows).toEqual([expect.stringMatching(/^R1 /)]);
  expect(JSON.parse(rows[0]?.slice(3) ?? "")).toMatchObject({
    path: "/api/list",
    query: { page: 3 },
    status: 200,
    step: 1,
  });
  expect(result.body).not.toMatch(/PRIVATE|\/api\/filters/);
  // Expanding the fields resumes the same recording without replaying the click or R1.
  result.tool("request_recording", {});
  await panel.locator("[data-allow=recording]").click();
  await expect(panel.locator("[data-record-start]")).toBeDisabled();
  await expect(panel.locator("[data-reload]")).toHaveCount(0);
  await panel.locator("[data-preset=custom]").click();
  await panel.locator("[data-field=requestHeaders]").check();
  await panel.locator("[data-apply-fields]").click();
  await panel.locator("[data-record-start]").click();
  const next = await provider.next();
  expect(evidence(next.body)).toEqual([]);
  expect(next.body).not.toContain("/api/list");
  next.finish("Done.");
  await expect(panel.locator("[data-message=done]")).toHaveCount(1);
  await expect.poll(badge).toBe("");
  await openSaved(panel);
  await expect(panel.locator("[data-request]")).toHaveCount(1);
  await expect(panel.locator("[data-request]")).toContainText("/api/list");
  expect(site.hits).toEqual([
    "/catalog",
    "/catalog",
    "/api/filters?page=41",
    "/api/list?page=3&search=PRIVATE",
  ]);
});

test("Agent follows its link, upgrades on the destination and still asks before acting there", async ({
  site,
  panelTab: panel,
  provider,
  page,
  context,
}) => {
  const other = await gallery();
  try {
    await context.route(`${other.origin}/**`, (route) => route.continue());
    await page.goto(`${site.origin}/catalog`);
    await page.evaluate((origin) => {
      const link = document.createElement("a");
      link.href = `${origin}/details`;
      link.textContent = "Visit gallery";
      document.body.append(link);
    }, other.origin);
    await page.bringToFront();
    await expect(panel.locator("[data-access=granted]")).toBeVisible();
    await panel.locator("[data-suggestion=agent]").click();
    (await provider.next()).tool("request_recording", {});
    await panel.locator("[data-allow=recording]").click();
    await panel.locator("[data-reload]").uncheck();
    await panel.locator("[data-record-start]").click();
    const ready = await provider.next();
    const live = panel.locator("[data-record-agent-live]");
    await expect(live).toContainText(site.origin);
    await page.evaluate(async () => (await fetch("/api/list?page=1")).json());
    ready.tool("snapshot", {});
    const seen = await provider.next();
    expect(evidence(seen.body)).toEqual([expect.stringMatching(/^R1 /)]);
    seen.tool("act", { steps: [{ do: "click", ref: refIn(seen.body, "Visit gallery") }] });
    const arrived = await provider.next();
    await expect(page).toHaveURL(`${other.origin}/details`);
    await expect(live).toContainText(other.origin);
    arrived.tool("request_recording", {});
    const review = panel.locator("[data-allow=recording]");
    await expect(panel.locator("fieldset").filter({ has: review })).toContainText(other.origin);
    await review.click();
    await expect(panel.locator("[data-reload]")).toHaveCount(0);
    await panel.locator("[data-preset=custom]").click();
    await panel.locator("[data-field=requestHeaders]").check();
    await panel.locator("[data-apply-fields]").click();
    await panel.locator("[data-record-start]").click();
    const upgraded = await provider.next();
    expect(evidence(upgraded.body)).toEqual([]);
    await page.evaluate(() => {
      const button = document.createElement("button");
      button.textContent = "Filters";
      button.onclick = () => {
        const request = new XMLHttpRequest();
        request.open("GET", "/api/list?page=2", false);
        request.setRequestHeader("Accept", "application/json");
        request.send();
      };
      document.body.append(button);
    });
    upgraded.tool("snapshot", {});
    const details = await provider.next();
    details.tool("act", { steps: [{ do: "click", ref: refIn(details.body, "Filters") }] });
    await expect(panel.locator("[data-site]")).toHaveText(new URL(other.origin).host);
    expect(other.hits).toEqual(["/details"]);
    await panel.locator("[data-allow=site]").click();
    const result = await provider.next();
    const rows = evidence(result.body);
    expect(rows).toEqual([expect.stringMatching(/^R2 /)]);
    expect(rows[0]).not.toContain(other.origin);
    expect(JSON.parse(rows[0]?.slice(3) ?? "")).toMatchObject({
      site: expect.any(Number),
      path: "/api/list",
      query: { page: 2 },
      requestHeaders: { accept: "application/json" },
    });
    result.finish("Done.");
    await expect(panel.locator("[data-message=done]")).toHaveCount(1);
    await openSaved(panel);
    await expect(panel.locator("[data-request]")).toContainText([site.origin, other.origin]);
    expect(site.hits).toEqual(["/catalog", "/api/list?page=1"]);
    expect(other.hits).toEqual(["/details", "/api/list?page=2"]);
  } finally {
    await other.close();
  }
});

test("a preconfigured recording waits for send and cannot restart after worker termination", async ({
  site,
  page,
  panelTab: panel,
  provider,
  context,
}) => {
  await page.goto(`${site.origin}/catalog`);
  await page.bringToFront();
  await expect(panel.locator("[data-access=granted]")).toBeVisible();
  await panel.locator("[data-mode-menu]").click();
  await panel.locator("[data-mode=agent]").click();
  await panel.locator("[data-record]").click();
  await panel.locator("[data-record-agent]").click();
  await panel.locator("[data-record-start]").click();
  await expect(panel.locator("[data-record-draft]")).toBeVisible();
  expect(site.hits).toEqual(["/catalog"]);
  expect(provider.calls).toHaveLength(0);
  await panel.locator("textarea").fill("Compare requests");
  await panel.locator("[data-send]").click();
  const first = await provider.next();
  expect(site.hits).toEqual(["/catalog", "/catalog"]);
  await expect(panel.locator("[data-record-agent-live]")).toBeVisible();
  const url = panel.url();
  await panel.close();
  await stopWorker(page);
  await expect.poll(first.closed).toBe(true);
  const reopened = await context.newPage();
  await reopened.goto(url);
  await expect(reopened.locator("[data-message=stopped]")).toBeVisible();
  await expect(reopened.locator("[data-record-agent-live]")).toHaveCount(0);
  await expect.poll(() => reopened.evaluate(() => chrome.action.getBadgeText({}))).toBe("");
  await page.evaluate(async () => (await fetch("/api/list?page=4")).json());
  expect(site.hits).toEqual(["/catalog", "/catalog", "/api/list?page=4"]);
  expect(provider.calls).toHaveLength(1);
});
