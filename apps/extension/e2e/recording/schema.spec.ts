import { expect, type Page } from "@playwright/test";
import { test } from "./gallery";

declare const Trial: typeof import("./worker");

async function reads(page: Page) {
  return page.evaluate(async () => {
    const malformed = await (await fetch("/api/list?malformed"))
      .json()
      .catch((error) => error.name);
    const response = await fetch("/api/list");
    const value = await response.json();
    const twice = await response.json().catch((error) => error.name);
    const controller = new AbortController();
    const stream = await fetch("/api/list?stream", { signal: controller.signal });
    const pending = stream.json().catch((error) => error.name);
    controller.abort();
    return { value, used: response.bodyUsed, twice, malformed, cancelled: await pending };
  });
}

test("a JSON read yields only an endpoint candidate; read errors, cancellation and teardown match baseline", async ({
  site,
  page,
  worker,
}) => {
  await page.goto(`${site.origin}/gallery`);
  const original = await page.evaluateHandle(() => Response.prototype.json);
  const baseline = await reads(page);
  expect(baseline).toMatchObject({
    used: true,
    twice: "TypeError",
    malformed: "SyntaxError",
    cancelled: "AbortError",
  });
  await worker.evaluate(() => Trial.prepare(false, true));
  await worker.evaluate(() => Trial.bind());
  expect(await reads(page)).toEqual(baseline);
  const { candidate, rows } = await worker.evaluate(() => Trial.stop());
  expect(candidate).toEqual({ path: "/api/list", fields: { items: "array", total: "number" } });
  expect(rows).toHaveLength(3);
  expect(JSON.stringify(rows)).not.toContain("PRIVATE");
  expect(rows.every((row) => !("schema" in row))).toBe(true);
  expect(await page.evaluate((fn) => Response.prototype.json === fn, original)).toBe(true);
  expect(await worker.evaluate(() => Trial.listening())).toBe(false);
  expect(site.hits.filter((url) => url.startsWith("/api/list"))).toHaveLength(6);
});

test("field types come from the actual JSON, not the endpoint name", async ({
  site,
  page,
  worker,
}) => {
  await page.goto(`${site.origin}/gallery`);
  await worker.evaluate(() => Trial.prepare(false, true));
  await worker.evaluate(() => Trial.bind());
  await page.evaluate(async () => (await fetch("/api/list?empty")).json());
  const { candidate } = await worker.evaluate(() => Trial.stop());
  expect(candidate).toEqual({ path: "/api/list", fields: { items: "null", total: "string" } });
});

test("large JSON, text consumption, foreign responses and another tab yield no candidate", async ({
  site,
  other,
  page,
  worker,
  context,
}) => {
  await page.goto(`${site.origin}/gallery`);
  const second = await context.newPage();
  await second.goto(`${site.origin}/second`);
  const original = await second.evaluateHandle(() => Response.prototype.json);
  await worker.evaluate(() => Trial.prepare(false, true));
  await worker.evaluate(() => Trial.bind());
  expect(await second.evaluate((fn) => Response.prototype.json === fn, original)).toBe(true);
  await second.evaluate(async () => (await fetch("/api/list")).json());
  const size = await page.evaluate(async (origin) => {
    await (await fetch(`${origin}/api/list`)).json();
    await (await fetch("/api/list")).text();
    return (await (await fetch("/api/list?large")).json()).token.length;
  }, other.origin);
  expect(size).toBe(512 * 1024);
  expect((await worker.evaluate(() => Trial.stop())).candidate).toBeUndefined();
});
