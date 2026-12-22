import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readCaptions } from "./read";

const page = { href: "https://www.bilibili.com/video/BV1234567890" };
const signed = "https://api.bilibili.com/x/player/wbi/v2?aid=1&cid=2&w_rid=made-up";
const track = { lan: "zh-CN", subtitle_url: "//i0.hdslb.com/a.json" };
const list = { code: 0, data: { subtitle: { subtitles: [track] } } };

beforeEach(() => {
  vi.useFakeTimers();
  page.href = "https://www.bilibili.com/video/BV1234567890";
  vi.stubGlobal("location", page);
  vi.stubGlobal("window", {
    player: { getManifest: () => ({ bvid: "BV1234567890", aid: 1, cid: 2, p: 1 }) },
  });
  vi.stubGlobal("document", { querySelector: () => null, title: "老房子" });
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ name: signed } as PerformanceEntry]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const run = async (fetch: (url: string) => Promise<Response>) => {
  vi.stubGlobal("fetch", fetch);
  const pending = readCaptions();
  await vi.advanceTimersByTimeAsync(14_000);
  return pending;
};
const site = async (url: string) =>
  Response.json(url === signed ? list : { body: [{ from: 0, to: 1, content: "先看窗缝" }] });

test("the packaged script picks the site's reader and returns its captions", async () => {
  expect(await run(site)).toMatchObject({ ok: true, captions: { title: "老房子" } });
});

test("a damaged answer or one that never comes ends as a failure in time", async () => {
  expect(await run(async () => new Response("<html>"))).toEqual({
    ok: false,
    reason: "unavailable",
  });
  expect(await run(() => new Promise(() => undefined))).toEqual({
    ok: false,
    reason: "unavailable",
  });
});

test("a result that arrives after the page moved on is dropped", async () => {
  const moved = await run((url) => {
    page.href = "https://www.bilibili.com/video/BV1234567890?p=2";
    return site(url);
  });
  expect(moved).toEqual({ ok: false, reason: "changed" });
});
