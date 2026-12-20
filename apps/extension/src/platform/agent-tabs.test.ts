import type { AgentTab } from "@sidesloth/core";
import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { fakeDoc } from "../testing/fake-page-access";
import { createAgentTabs } from "./agent-tabs";

const page: AgentTab = {
  tabId: 8,
  url: "https://news.test/story?edition=2#intro",
  title: "Local fixture",
  loaded: true,
  access: "granted",
};

async function setup() {
  const tab = {
    ...(await fakeBrowser.tabs.create({ url: page.url })),
    id: page.tabId,
    title: page.title,
    windowId: 7,
    discarded: false,
    status: "complete" as const,
  };
  const stop = new AbortController();
  const onRead = vi.fn();
  const get = vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(async () => tab);
  const contains = vi
    .spyOn(fakeBrowser.permissions, "contains")
    .mockImplementation(async () => false);
  const inject = vi
    .spyOn(fakeBrowser.scripting, "executeScript")
    .mockRejectedValue(Error("no host grant"));
  const request = vi.spyOn(fakeBrowser.permissions, "request");
  return {
    tab,
    get,
    stop,
    onRead,
    contains,
    inject,
    request,
    tabs: createAgentTabs(tab.windowId, stop.signal, onRead),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

test("listing uses only the sending window and never probes discarded, unloaded, granted or restricted pages", async () => {
  const { tab, tabs, inject, request, contains } = await setup();
  contains.mockImplementation(async () => true);
  const query = vi
    .spyOn(fakeBrowser.tabs, "query")
    .mockImplementation(async () => [
      tab,
      { ...tab, id: 9, discarded: true },
      { ...tab, id: 10, status: "unloaded" },
      { ...tab, id: 11, url: "chrome://settings/" },
      { ...tab, id: 12, url: "https://microsoftedge.microsoft.com/addons/detail/xyz" },
      { ...tab, id: 13, windowId: 42 },
    ]);
  expect(await tabs.list()).toMatchObject([
    page,
    { tabId: 9, loaded: false },
    { tabId: 10, loaded: false },
    { tabId: 11, access: "unsupported" },
    { tabId: 12, access: "unsupported" },
  ]);
  expect(query).toHaveBeenCalledWith({ windowId: tab.windowId });
  expect(contains).toHaveBeenCalledWith({ origins: ["https://news.test/*"] });
  expect(inject).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

test("after a grant inspect sees it immediately, and an activeTab probe also counts without a host grant", async () => {
  const { tabs, inject, request, contains } = await setup();
  expect(await tabs.inspect(page.tabId)).toEqual({ ...page, access: "needs-grant" });
  contains.mockImplementationOnce(async () => true);
  expect(await tabs.inspect(page.tabId)).toEqual(page);
  inject.mockImplementationOnce(async () => [{ frameId: 0, documentId: "doc", result: true }]);
  expect(await tabs.inspect(page.tabId)).toEqual(page);
  expect(inject).toHaveBeenCalledTimes(2);
  for (const [options] of inject.mock.calls) expect(options).not.toHaveProperty("files");
  expect(request).not.toHaveBeenCalled();
});

test("missing permission data is not a grant and a new page's probe cannot authorize an old URL", async () => {
  const { tab, tabs, contains, inject, get } = await setup();
  contains.mockRejectedValueOnce(Error("permissions unavailable"));
  expect(await tabs.inspect(page.tabId)).toMatchObject({ access: "needs-grant" });
  vi.spyOn(fakeBrowser.tabs, "query").mockImplementation(async () => [tab]);
  inject.mockImplementationOnce(async () => [{ frameId: 0, documentId: "new", result: true }]);
  get.mockImplementationOnce(async () => ({ ...tab, url: "https://another.test/" }));
  expect(await tabs.list()).toEqual([]);
});

test("a stalled activeTab probe is bounded and never triggers a permission prompt or reload", async () => {
  const { tabs, inject, request } = await setup();
  vi.useFakeTimers();
  const reload = vi.spyOn(fakeBrowser.tabs, "reload");
  inject.mockImplementation(() => new Promise(() => {}));
  const check = tabs.inspect(page.tabId);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await check).toEqual({ ...page, access: "needs-grant" });
  expect(request).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

test("closed, moved, unloaded and navigated tabs are not read, even with an earlier grant", async () => {
  const { tab, tabs, get, inject, onRead } = await setup();
  get.mockRejectedValueOnce(Error("closed"));
  expect(await tabs.inspect(page.tabId)).toBeUndefined();
  get.mockImplementationOnce(async () => ({ ...tab, windowId: 21 }));
  expect(await tabs.inspect(page.tabId)).toBeUndefined();
  for (const change of [
    { windowId: 21 },
    { discarded: true },
    { url: "https://news.test/story?edition=3" },
  ]) {
    get.mockImplementationOnce(async () => ({ ...tab, ...change }));
    expect(await tabs.read(page)).toMatch(/changed/);
  }
  expect(inject).not.toHaveBeenCalled();
  expect(onRead).not.toHaveBeenCalled();
});

test("the background registers the origin before injection, ignores hash changes and drops a read moved mid-flight", async () => {
  const { tab, tabs, get, inject, onRead } = await setup();
  const doc = fakeDoc("https://news.test/story?edition=2#end");
  inject.mockImplementation(async () => [
    { frameId: 0, documentId: "doc", result: { ok: true, doc } },
  ]);
  expect(await tabs.read(page)).toEqual({ doc, documentId: "doc" });
  expect(onRead).toHaveBeenCalledWith("https://news.test");
  expect(onRead).toHaveBeenCalledBefore(inject);
  get
    .mockImplementationOnce(async () => tab)
    .mockImplementationOnce(async () => ({ ...tab, windowId: 9 }));
  expect(await tabs.read(page)).toMatch(/changed/);
});

test("an unresponsive reader returns a short tool error, cancellation prevents further work", async () => {
  const { tabs, stop, inject } = await setup();
  vi.useFakeTimers();
  inject.mockImplementation(() => new Promise(() => {}));
  const pending = tabs.read(page);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await pending).toMatch(/did not respond/);
  stop.abort();
  await expect(tabs.read(page)).rejects.toMatchObject({ name: "AbortError" });
  expect(inject).toHaveBeenCalledOnce();
});
