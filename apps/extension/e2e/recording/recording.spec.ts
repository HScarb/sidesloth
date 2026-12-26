import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./gallery";

declare const chrome: typeof browser;

declare const Trial: typeof import("./worker");

async function list(page: Page, number: number) {
  return page.evaluate(async (n) => {
    const response = await fetch("/api/list?sort=asc&search=PRIVATE", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category: "mountains", page: n, pageSize: 20, password: "PRIVATE" }),
    });
    return response.json();
  }, number);
}

test("only the revalidated gallery tab contributes pagination after one refresh", async ({
  site,
  other,
  context,
  page,
  worker,
}) => {
  await page.goto(`${site.origin}/gallery`);
  await page.evaluate(() => Reflect.get(window, "early"));
  const opened = context.waitForEvent("page");
  await worker.evaluate((url) => chrome.windows.create({ url }), `${site.origin}/second`);
  const second = await opened;
  await second.waitForURL(`${site.origin}/second`);
  const loaded = page.waitForEvent("load");
  await worker.evaluate(() => Trial.prepare(true));
  await loaded;
  await page.evaluate(() => Reflect.get(window, "early"));
  await worker.evaluate(() => Trial.bind());
  await list(second, 4);
  await page.frames()[1]?.evaluate(async () => (await fetch("/api/list?page=5")).json());
  await page.evaluate(
    async (origin) => (await fetch(`${origin}/api/list?page=6`)).json(),
    other.origin,
  );
  await list(page, 1);
  await list(page, 2);
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", "/api/filters?page=3");
        xhr.onload = () => resolve();
        xhr.onerror = reject;
        xhr.send();
      }),
  );
  await expect.poll(() => worker.evaluate(() => Trial.completed())).toBe(3);
  const { rows, candidate } = await worker.evaluate(() => Trial.stop());
  expect(candidate).toBeUndefined();
  expect(rows).toHaveLength(3);
  for (const [i, row] of rows.slice(0, 2).entries()) {
    expect(row).toMatchObject({
      path: "/api/list",
      method: "POST",
      status: 200,
      query: { sort: "asc" },
      body: { category: "mountains", page: i + 1, pageSize: 20 },
      metrics: { durationMs: expect.any(Number), declaredBytes: expect.any(Number) },
    });
  }
  expect(rows[2]).toMatchObject({ path: "/api/filters", query: { page: 3 }, status: 200 });
  expect(JSON.stringify(rows)).not.toContain("PRIVATE");
  await list(page, 7);
  expect(await worker.evaluate(() => Trial.listening())).toBe(false);
  // The iframe navigation and the early fetch race each other.
  expect([...site.hits].sort()).toEqual(
    [
      "/gallery",
      "/api/filters?page=9",
      "/child",
      "/second",
      "/gallery",
      "/api/filters?page=9",
      "/child",
      "/api/list?sort=asc&search=PRIVATE",
      "/api/list?page=5",
      "/api/list?sort=asc&search=PRIVATE",
      "/api/list?sort=asc&search=PRIVATE",
      "/api/filters?page=3",
      "/api/list?sort=asc&search=PRIVATE",
    ].sort(),
  );
  expect(other.hits).toEqual(["/api/list?page=6"]);
});

test("a same-URL navigation between preparation and binding rejects the replacement document", async ({
  site,
  page,
  worker,
}) => {
  await page.goto(`${site.origin}/gallery`);
  await worker.evaluate(() => Trial.prepare(false));
  await page.reload();
  await expect(worker.evaluate(() => Trial.bind())).rejects.toThrow("Unexpected gallery document");
  expect(await worker.evaluate(() => Trial.listening())).toBe(false);
});

test("without refresh, 20 start and stop cycles leave no listeners or page requests", async ({
  site,
  page,
  worker,
}) => {
  await page.goto(`${site.origin}/gallery`);
  await page.evaluate(() => Reflect.get(window, "early"));
  for (let i = 0; i < 20; i++) {
    await worker.evaluate(() => Trial.prepare(false));
    await worker.evaluate(() => Trial.bind());
    expect(await worker.evaluate(() => Trial.listening())).toBe(true);
    expect(await worker.evaluate(() => Trial.stop())).toEqual({ rows: [] });
    expect(await worker.evaluate(() => Trial.listening())).toBe(false);
  }
  expect(site.hits).toHaveLength(3);
});
