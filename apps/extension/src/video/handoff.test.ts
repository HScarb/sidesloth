import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Browser } from "wxt/browser";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { parseVideoHandoff, resolveVideoHandoff, type VideoHandoff } from "./handoff";
import { clearSummaries, saveSummary } from "./storage";

const origin = "https://www.bilibili.com";
const url = `${origin}/video/BV1234567890?p=2`;
const key = "bilibili:BV1234567890:2";
const tab = { id: 8, windowId: 3, url };
const frame = { frameId: 0, documentId: "doc", result: url };
const summary = "概述。\n- **要点**：说明";
const text = `## 总结\n${summary}\n## 章节\n### 窗 [0:00](time:0)\n- 漏风 [0:45](time:45)\n### 门 [2:15](time:135)\n- 门底\n### 无时间\n- 不能夹带\n### 结尾 [2:15](time:135)\n最后一段`;
const save = (value: string) => saveSummary({ key, model: "m", text: value });
let ref: VideoHandoff;

beforeEach(async () => {
  fakeBrowser.reset();
  vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(async () => tab as Browser.tabs.Tab);
  vi.spyOn(fakeBrowser.scripting, "executeScript").mockImplementation(async () => [frame]);
  ref = { at: 1, tabId: 8, documentId: "doc", key, revision: await save(text) };
});
afterEach(() => vi.restoreAllMocks());

test("inbox parsing validates shape (not age) and discards extra content", () => {
  expect(parseVideoHandoff({ ...ref, text: "injected" })).toEqual(ref);
  for (const change of [
    { at: NaN },
    { tabId: -1 },
    { documentId: "" },
    { key: 1 },
    { revision: "" },
    { chapterIndex: -1 },
    { chapterIndex: 0.5 },
    { chapterIndex: null },
  ])
    expect(parseVideoHandoff({ ...ref, ...change })).toBeUndefined();
});

test("the summary excludes chapters; chapter selection follows displayed order, not time", async () => {
  const chapter = (chapterIndex: number) => resolveVideoHandoff({ ...ref, chapterIndex }, 3);
  expect(await resolveVideoHandoff(ref, 3)).toEqual({ origin, text: summary });
  expect(await chapter(0)).toEqual({ origin, text: "窗\n- 漏风 0:45", start: 0 });
  expect(await chapter(1)).toEqual({ origin, text: "门\n- 门底", start: 135 });
  expect(await chapter(2)).toBeUndefined();
  expect(await chapter(3)).toEqual({ origin, text: "结尾\n最后一段", start: 135 });
  expect(await chapter(4)).toBeUndefined();
});

test("window, tab, document, part and permission must all still match", async () => {
  expect(await resolveVideoHandoff(ref, 4)).toBeUndefined();
  expect(await resolveVideoHandoff({ ...ref, tabId: 7 }, 3)).toBeUndefined();
  expect(await resolveVideoHandoff({ ...ref, documentId: "old" }, 3)).toBeUndefined();
  const next = url.replace("p=2", "p=3");
  vi.mocked(fakeBrowser.tabs.get).mockImplementationOnce(
    async () => ({ ...tab, url: next }) as Browser.tabs.Tab,
  );
  expect(await resolveVideoHandoff(ref, 3)).toBeUndefined();
  vi.mocked(fakeBrowser.scripting.executeScript).mockImplementationOnce(async () => [
    { ...frame, result: next },
  ]);
  expect(await resolveVideoHandoff(ref, 3)).toBeUndefined();
  vi.mocked(fakeBrowser.scripting.executeScript).mockRejectedValueOnce(new Error("revoked"));
  expect(await resolveVideoHandoff(ref, 3)).toBeUndefined();
  vi.mocked(fakeBrowser.tabs.get).mockRejectedValueOnce(new Error("closed"));
  expect(await resolveVideoHandoff(ref, 3)).toBeUndefined();
});

test("a late probe cannot restore a revoked or unreadable selection", async () => {
  vi.spyOn(fakeBrowser.storage.local, "get").mockRejectedValueOnce(new Error("unreadable"));
  expect(await resolveVideoHandoff(ref, 3)).toBeUndefined();
  const late = Promise.withResolvers<(typeof frame)[]>();
  vi.mocked(fakeBrowser.scripting.executeScript).mockImplementationOnce(() => late.promise);
  vi.useFakeTimers();
  try {
    const pending = resolveVideoHandoff(ref, 3);
    await vi.runAllTimersAsync();
    late.resolve([frame]);
    expect(await pending).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

test("replacement, clearing and oversize text never fall back to a different result", async () => {
  const revision = await save("x".repeat(12_000));
  expect(await resolveVideoHandoff(ref, 3)).toBeUndefined();
  expect((await resolveVideoHandoff({ ...ref, revision }, 3))?.text).toHaveLength(12_000);
  const long = { ...ref, revision: await save("x".repeat(12_001)) };
  expect(await resolveVideoHandoff(long, 3)).toBeUndefined();
  const current = { ...ref, revision: await save(text) };
  await clearSummaries();
  expect(await resolveVideoHandoff(current, 3)).toBeUndefined();
});
