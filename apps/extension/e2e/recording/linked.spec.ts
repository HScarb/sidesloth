import { readFileSync } from "node:fs";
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

function expectIncrement(body: string, number: number, method: string, step?: number) {
  // Page snapshots can contain origins. Check the complete recording block independently.
  const blocks = evidence(body);
  const prefix = `Requests: ${number}\nR${number} `;
  expect(blocks).toEqual([expect.stringContaining(prefix)]);
  const row = JSON.parse(blocks[0]?.slice(prefix.length) ?? "") as { step?: number };
  expect(row).toEqual({
    method,
    status: 200,
    segment: expect.any(Number),
    step: step ?? (row.step === undefined ? undefined : expect.any(Number)),
  });
}

async function exportedRows(panel: Page) {
  const download = panel.waitForEvent("download");
  await panel.locator("[data-record-export]").click();
  await panel.locator("[data-confirm-export]").click();
  const text = readFileSync(await (await download).path(), "utf8");
  expect(text).not.toContain("PRIVATE");
  const { rows } = JSON.parse(text) as { rows: Record<string, unknown>[] };
  expect(rows).toHaveLength(2);
  return rows;
}

async function attachSecond(
  panel: Page,
  origin: string,
  saved: Record<string, unknown> | undefined,
) {
  if (!saved) throw new Error("Missing second request");
  const { format, ...fields } = saved;
  expect(format).toBe(2);
  await panel.locator('[data-share-request="1"]').check();
  await panel.locator("[data-record-preview]").click();
  const preview = await panel.locator("[data-share-preview]").innerText();
  expect(preview).toMatch(/^R2 /);
  expect(preview).not.toContain("</recording>");
  expect(JSON.parse(preview.slice(3))).toEqual({ origin, ...fields });
  await panel.locator("[data-preview-close]").click();
  await panel.locator("[data-share-recording]").click();
  await expect(panel.locator("[data-record-draft]")).toContainText("E2E");
  expect(await panel.locator("[data-draft-preview]").textContent()).toBe(preview);
  return preview;
}

test("inspect across widths, jump pages and review the selected batch from the draft", async ({
  site,
  panelTab: panel,
  page,
  provider,
}) => {
  await panel.setViewportSize({ width: 530, height: 820 });
  await page.goto(`${site.origin}/catalog`);
  await page.bringToFront();
  await panel.locator("[data-record]").click();
  await panel.locator("[data-record-new]").click();
  await panel.locator("[data-reload]").uncheck();
  await panel.locator("[data-record-start]").click();
  await expect(panel.locator("[data-record-live]")).toBeVisible();
  await page.evaluate(async () => {
    for (let i = 0; i < 25; i++)
      await (await fetch(`/api/${i % 2 ? "gallery" : "filters"}?page=${i}`)).json();
  });
  await expect(panel.locator("[data-record-live]")).toContainText("· 25 ·");
  await panel.bringToFront();
  await panel.locator("[data-record]").click();
  const requests = panel.locator("[data-request]");
  const rowHeight = () => requests.first().evaluate((el) => el.getBoundingClientRect().height);
  expect(await rowHeight()).toBeLessThanOrEqual(24);
  await expect(requests).toHaveCount(20);
  await expect(panel.locator("[data-request-detail]")).toHaveCount(0);
  const snapshot = (name: string) =>
    panel.screenshot({ path: test.info().outputPath(`${name}.png`), animations: "disabled" });
  await snapshot("timeline");
  await panel.locator("[data-select-page]").check();
  const jump = panel.locator("[data-jump]");
  await jump.fill("2");
  await jump.press("Enter");
  await expect(requests).toHaveCount(5);
  await panel.locator('[data-request="24"]').click();
  const detail = panel.locator("[data-request-detail]");
  await expect(detail).toContainText("page=24");
  await expect(requests.first()).toBeVisible();
  expect(await rowHeight()).toBeLessThanOrEqual(24);
  await panel.locator("[data-detail-prev]").click();
  await expect(detail).toContainText("page=23");
  await snapshot("split");
  await panel.setViewportSize({ width: 320, height: 640 });
  await panel.emulateMedia({ colorScheme: "dark" });
  await expect(panel.locator("html")).toHaveAttribute("data-theme", "dark");
  await panel.evaluate(() => {
    document.documentElement.dataset.textSize = "larger";
  });
  await expect(panel.locator("html")).toHaveCSS("font-size", "20px");
  await expect(requests.first()).toBeHidden();
  await expect(detail).toBeVisible();
  const fits = () =>
    panel.locator("[data-record-result]").evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(await fits()).toBe(true);
  await snapshot("narrow");
  await panel.locator("[data-detail-close]").click();
  await expect(panel.locator('[data-request="23"]')).toBeFocused();
  await panel.locator("[data-record-prev]").click();
  await expect(panel.locator("[data-share-request]:checked")).toHaveCount(20);
  await panel.locator("[data-select-all]").click();
  expect(await fits()).toBe(true);
  await snapshot("selected");
  await panel.locator("[data-share-recording]").click();
  await panel.locator("[data-batch-next]").click();
  const preview = await panel.locator("[data-share-preview]").innerText();
  expect(preview).toMatch(/^R21 /);
  await panel.locator("[data-share-batch]").click();
  await expect(panel.locator("[data-record-draft]")).toContainText("R25");
  await panel.locator("[data-record-review]").click();
  await panel.locator("[data-record-preview]").click();
  expect(await panel.locator("[data-share-preview]").innerText()).toBe(preview);
  expect(provider.calls).toHaveLength(0);
});

test("manual history exports the raw request and sends only its exact preview, once", async ({
  site,
  panelTab: panel,
  provider,
  page,
}) => {
  await page.goto(`${site.origin}/catalog`);
  await page.bringToFront();
  await panel.locator("[data-record]").click();
  await panel.locator("[data-record-new]").click();
  await panel.locator("[data-preset=detailed]").click();
  await panel.locator("[data-reload]").uncheck();
  await panel.locator("[data-record-start]").click();
  await expect(panel.locator("[data-record-live]")).toBeVisible();
  const request = {
    path: "/_graphql/IssueList%2FByRepository",
    query: "?label=help+wanted&label=&label=ice%2Blake&cursor=%2Fend",
    method: "POST",
    body: JSON.stringify({
      query:
        "query IssueList($input: IssueFilters!) { issues(filters: $input) { nodes { title } } }",
      variables: { input: { page: 2, labels: ["山川", "</recording>"], owner: "alpine-labs" } },
      ids: Array.from({ length: 181 }, (_, i) => `issue-${i}`),
    }),
  };
  await page.evaluate(async ({ path, query, method, body }) => {
    await (await fetch("/api/filters?page=41")).json();
    const list = await fetch(path + query, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Gallery-Operation": "ice-request",
        "X-Long-Header-Name-For-Recording": "long-value".repeat(12),
      },
      body,
    });
    await list.json();
  }, request);
  expect(site.hits).toContain(request.path + request.query);
  await expect(panel.locator("[data-record-live]")).toContainText("· 2 ·");
  await panel.locator("[data-record]").click();
  await expect(panel.locator("[data-record-result=stopped]")).toBeVisible();
  await panel.locator("[data-record-close]").click();
  await expect(panel.locator("[data-record-remove]")).toBeVisible();
  await panel.reload(); // Lose both the in-memory result and its draft reference.
  await panel.setViewportSize({ width: 543, height: 863 });
  await openSaved(panel);
  await expect(panel.locator("[data-request]")).toHaveCount(2);
  await panel.locator('[data-request="1"]').click();
  const detail = panel.locator("[data-request-detail]");
  await expect(detail).toContainText(request.path);
  await expect(panel.locator('[data-request="1"] [data-method="POST"]')).toBeVisible();
  await expect(detail.locator(".rec-method")).toHaveText("POST");
  const general = await detail.textContent();
  await panel.locator("[data-record-tab=payload]").click();
  const tree = detail.locator("[data-field-value=body] .rec-json");
  const branch = (key: string) => tree.getByRole("button", { name: new RegExp(`"${key}"`) });
  for (const key of ["variables", "input", "labels"]) await branch(key).click();
  await expect(tree).toContainText("山川");
  await panel.screenshot({ path: test.info().outputPath("payload.png") });
  await branch("ids").click();
  // Scroll through a long array without a Next button or mounting all children upfront.
  const scroll = detail.getByRole("tabpanel");
  await expect
    .poll(async () => {
      await scroll.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      return tree.getByText('"issue-180"', { exact: true }).count();
    })
    .toBe(1);
  expect(JSON.parse((await tree.textContent()) ?? "")).toEqual(JSON.parse(request.body));
  await branch("variables").click();
  await expect(tree).not.toContainText("山川");
  await panel.locator("[data-record-tab=headers]").click();
  const text = [general, await detail.textContent()].join(" ");
  await expect(detail.locator(".rec-headers button")).toHaveCount(0);
  const headers = detail.locator(".rec-headers");
  const checkHeaders = async () => {
    for (const group of await headers.all()) {
      const aligned = await group.locator("dt").evaluateAll((names) =>
        names.every((name) => {
          const value = name.nextElementSibling;
          if (!value) return false;
          const left = name.getBoundingClientRect(),
            right = value.getBoundingClientRect();
          return (
            left.right <= right.left &&
            Math.abs(left.top - right.top) < 3 &&
            getComputedStyle(name).whiteSpace === "nowrap"
          );
        }),
      );
      expect(aligned).toBe(true);
    }
    const long = detail.locator("dd").filter({ hasText: "long-valuelong-value" });
    expect(
      await long.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.clientHeight > parseFloat(getComputedStyle(el).lineHeight),
      ),
    ).toBe(true);
  };
  await checkHeaders();
  await panel.screenshot({ path: test.info().outputPath("headers.png") });
  await panel.setViewportSize({ width: 320, height: 640 });
  await checkHeaders();
  await panel.screenshot({ path: test.info().outputPath("headers-narrow.png") });
  await panel.setViewportSize({ width: 543, height: 863 });
  await panel.locator("[data-record-tab=raw]").click();
  await expect(detail.locator(".rec-json-key").first()).toBeVisible();
  await panel.screenshot({ path: test.info().outputPath("raw.png") });
  await panel.locator("[data-detail-close]").click();
  for (const value of [request.query, "ice-request", "frost-reply"]) {
    expect(text).toContain(value);
  }
  expect(text).not.toContain("PRIVATE");
  const rows = await exportedRows(panel);
  expect(rows).toMatchObject([
    { path: "/api/filters", query: "?page=41" },
    {
      ...request,
      format: 2,
      status: 200,
      requestHeaders: expect.arrayContaining([
        [expect.stringMatching(/^x-gallery-operation$/i), "ice-request"],
      ]),
      responseHeaders: expect.arrayContaining([
        [expect.stringMatching(/^x-gallery-trace$/i), "frost-reply"],
      ]),
    },
  ]);
  const preview = await attachSecond(panel, site.origin, rows[1]);
  await panel.locator("textarea").fill("Which page?");
  expect(provider.calls).toHaveLength(0);
  await panel.locator("[data-send]").click();
  const first = await provider.next();
  expect(evidence(first.body)).toEqual([preview]);
  expect(first.body).not.toMatch(/PRIVATE|\/api\/filters|Local gallery/);
  first.finish("Two.");
  await expect(panel.locator("[data-message=done]")).toHaveCount(1);
  await panel.locator("[data-detach]").click();
  await panel.locator("textarea").fill("What did I ask?");
  await panel.locator("[data-send]").click();
  const followUp = await provider.next();
  expect(followUp.body).toContain("Which page?");
  expect(followUp.body).not.toMatch(
    /PRIVATE|\/api\/filters|IssueList|alpine-labs|ice-request|frost-reply/,
  );
  expect(followUp.body).not.toContain(site.origin);
  expect(evidence(followUp.body)).toEqual([]);
  followUp.finish("The page number.");
  await expect(panel.locator("[data-message=done]")).toHaveCount(2);
});

async function askToRecord(panel: Page) {
  await panel.locator("[data-mode-menu]").click();
  await panel.locator("[data-mode=agent]").click();
  await panel.locator("textarea").fill("Record the gallery requests.");
  await panel.locator("[data-send]").click();
}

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
        request.open("POST", "/api/list?page=3&search=hidden-increment", false);
        request.setRequestHeader("Content-Type", "application/json");
        request.send(JSON.stringify({ filter: "alpine-submit" }));
      };
      document.body.append(button);
    });
  });
  await page.goto(`${site.origin}/catalog`);
  await page.bringToFront();
  await expect(panelTab.locator("[data-access=granted]")).toBeVisible();
  await askToRecord(panelTab);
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
  expectIncrement(result.body, 1, "POST", 1);
  expect(result.body).not.toMatch(/PRIVATE|\/api\/(filters|list)|hidden-increment|alpine-submit/);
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
  expect(next.body).not.toMatch(/\/api\/list|hidden-increment|alpine-submit/);
  next.finish("Done.");
  await expect(panel.locator("[data-message=done]")).toHaveCount(1);
  await expect.poll(badge).toBe("");
  await openSaved(panel);
  await expect(panel.locator("[data-request]")).toHaveCount(1);
  await panel.locator("[data-request]").click();
  await expect(panel.locator("[data-request-detail]")).toContainText("/api/list");
  await panel.locator("[data-record-tab=payload]").click();
  await expect(panel.locator("[data-request-detail]")).toContainText("alpine-submit");
  expect(site.hits).toEqual([
    "/catalog",
    "/catalog",
    "/api/filters?page=41",
    "/api/list?page=3&search=hidden-increment",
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
      link.href = `${origin}/details?code=123`;
      link.textContent = "Visit gallery";
      document.body.append(link);
    }, other.origin);
    await page.bringToFront();
    await expect(panel.locator("[data-access=granted]")).toBeVisible();
    await askToRecord(panel);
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
    expectIncrement(seen.body, 1, "GET");
    expect(seen.body).not.toContain("/api/list");
    seen.tool("act", { steps: [{ do: "click", ref: refIn(seen.body, "Visit gallery") }] });
    const arrived = await provider.next();
    await expect(page).toHaveURL(`${other.origin}/details?code=123`);
    await expect(live).toContainText(other.origin);
    arrived.tool("request_recording", {});
    const review = panel.locator("[data-allow=recording]");
    await expect(panel.locator("fieldset").filter({ has: review })).toContainText(other.origin);
    await review.click();
    await expect(panel.locator("[data-reload]")).toHaveCount(0);
    await panel.locator("[data-preset=custom]").click();
    await panel.locator("[data-field=requestHeaders]").check();
    await panel.locator("[data-field=responseHeaders]").check();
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
        request.setRequestHeader("X-Gallery-Operation", "summit-request");
        request.send();
      };
      document.body.append(button);
    });
    upgraded.tool("snapshot", {});
    const details = await provider.next();
    details.tool("act", { steps: [{ do: "click", ref: refIn(details.body, "Filters") }] });
    await expect(panel.locator("[data-site]")).toHaveText(new URL(other.origin).host);
    expect(other.hits).toEqual(["/details?code=123"]);
    await panel.locator("[data-allow=site]").click();
    const result = await provider.next();
    expectIncrement(result.body, 2, "GET");
    expect(result.body).not.toMatch(/\/api\/list|summit-request|frost-reply|PRIVATE/);
    const calls = provider.calls.length;
    result.finish("Done.");
    await expect(panel.locator("[data-message=done]")).toHaveCount(1);
    await openSaved(panel);
    await expect(panel.locator("[data-request]")).toContainText([site.origin, other.origin]);
    const rows = await exportedRows(panel);
    expect(rows[0]).not.toHaveProperty("requestHeaders");
    expect(rows[0]).not.toHaveProperty("responseHeaders");
    expect(rows[1]).toMatchObject({
      origin: other.origin,
      path: "/api/list",
      query: "?page=2",
      requestHeaders: expect.arrayContaining([
        [expect.stringMatching(/^accept$/i), "application/json"],
        [expect.stringMatching(/^x-gallery-operation$/i), "summit-request"],
      ]),
      responseHeaders: expect.arrayContaining([
        [expect.stringMatching(/^x-gallery-trace$/i), "frost-reply"],
      ]),
    });
    const preview = await attachSecond(panel, other.origin, rows[1]);
    await panel.locator("textarea").fill("Describe the selected request.");
    expect(provider.calls).toHaveLength(calls);
    await panel.locator("[data-send]").click();
    const shared = await provider.next();
    expect(evidence(shared.body)).toEqual([preview]);
    expect(shared.body).not.toMatch(/\?page=1\b|PRIVATE/);
    shared.finish("The second page.");
    await expect(panel.locator("[data-message=done]")).toHaveCount(2);
    expect(site.hits).toEqual(["/catalog", "/api/list?page=1"]);
    expect(other.hits).toEqual(["/details?code=123", "/api/list?page=2"]);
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
  await panel.locator("[data-record-new]").click();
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
