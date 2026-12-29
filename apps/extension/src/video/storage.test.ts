import { beforeEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { syncVideoScripts } from "./register";
import {
  clearSummaries,
  findSummary,
  parseVideoSettings,
  saveSummary,
  updateVideoSettings,
} from "./storage";

beforeEach(() => fakeBrowser.reset());

test("X is opt-in on install and when upgrading existing video settings", () => {
  expect(parseVideoSettings(undefined)).toEqual({
    auto: true,
    youtube: true,
    bilibili: true,
    x: false,
  });
  const legacy = { auto: false, youtube: false, bilibili: true };
  expect(parseVideoSettings(legacy)).toEqual({ ...legacy, x: false });
  expect(parseVideoSettings({ ...legacy, x: "true" })).toEqual({ ...legacy, x: false });
});

test("damaged settings never start summaries on their own", () => {
  expect(parseVideoSettings({ auto: "yes" })).toEqual({
    auto: false,
    youtube: true,
    bilibili: true,
    x: false,
  });
});

test("one hundred summaries are kept and the least recently used one goes first", async () => {
  const summary = (i: number) => ({ key: `youtube:${i}:1`, text: `t${i}`, model: "m" });
  for (let i = 0; i < 100; i++) await saveSummary(summary(i));
  expect(await findSummary("youtube:0:1")).toMatchObject(summary(0));
  await saveSummary(summary(100));
  expect(await findSummary("youtube:0:1")).toBeDefined();
  expect(await findSummary("youtube:1:1")).toBeUndefined();
  await saveSummary({ ...summary(2), text: "again" });
  expect((await findSummary("youtube:2:1"))?.text).toBe("again");
  await clearSummaries();
  expect(await findSummary("youtube:2:1")).toBeUndefined();
});

test("scripts are registered for the sites that show the box, and taken back when one is hidden", async () => {
  const registered = new Map<string, { id: string; matches?: string[] }>();
  const scripting = {
    getRegisteredContentScripts: vi.fn(async () => [...registered.values()]),
    registerContentScripts: vi.fn(async (scripts: { id: string; matches?: string[] }[]) => {
      for (const script of scripts) {
        if (registered.has(script.id)) throw new Error(`Duplicate script ID '${script.id}'`);
        registered.set(script.id, script);
      }
    }),
    unregisterContentScripts: vi.fn(async ({ ids }: { ids: string[] }) => {
      for (const id of ids) registered.delete(id);
    }),
  };
  Object.assign(fakeBrowser.scripting, scripting);
  // An update and a restart may both ask at once.
  await Promise.all([syncVideoScripts(), syncVideoScripts()]);
  expect([...registered.values()].flatMap((script) => script.matches)).toEqual([
    "https://www.youtube.com/*",
    "https://www.bilibili.com/video/*",
  ]);
  await updateVideoSettings({ youtube: false, x: true });
  await syncVideoScripts();
  expect(registered.get("video-x")).toEqual({
    id: "video-x",
    js: ["x-video.js"],
    matches: ["https://x.com/*"],
    runAt: "document_idle",
    allFrames: false,
  });
  await updateVideoSettings({ auto: false });
  await syncVideoScripts();
  expect([...registered.keys()]).toEqual(["video-bilibili", "video-x"]);
  await updateVideoSettings({ x: false });
  await syncVideoScripts();
  expect([...registered.keys()]).toEqual(["video-bilibili"]);
});
