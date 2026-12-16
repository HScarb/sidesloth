import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { createChromePageAccess } from "./page-access";

const page = { tabId: 8, title: "Local fixture", url: "https://news.example.test/path?secret=1" };

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

test("URL visibility alone does not grant read access", async () => {
  const adapter = createChromePageAccess();
  const request = vi.spyOn(fakeBrowser.permissions, "request");
  const read = vi.spyOn(fakeBrowser.scripting, "executeScript").mockRejectedValue(new Error());
  expect(await adapter.access(page)).toBe("needs-grant");
  expect(request).not.toHaveBeenCalled();
  read.mockImplementation(async () => [{ frameId: 0, documentId: "current", result: page.title }]);
  expect(await adapter.access(page)).toBe("granted");
});

test("a missing URL or a restricted page never causes a host request or injection", async () => {
  const adapter = createChromePageAccess();
  const request = vi.spyOn(fakeBrowser.permissions, "request");
  const read = vi.spyOn(fakeBrowser.scripting, "executeScript");
  for (const url of [
    "chrome://settings/",
    "edge://version/",
    "https://chromewebstore.google.com/",
  ]) {
    expect(await adapter.access({ ...page, url })).toBe("unsupported");
    expect(await adapter.requestAccess({ ...page, url })).toBe("unsupported");
  }
  expect(await adapter.access({ ...page, url: null })).toBe("needs-grant");
  expect(await adapter.requestAccess({ ...page, url: null })).toBe("needs-grant");
  expect(request).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

test("only the tabs variant requests the clicked site synchronously and respects denial", async () => {
  const adapter = createChromePageAccess();
  const manifest = vi.spyOn(fakeBrowser.runtime, "getManifest");
  const request = vi
    .spyOn(fakeBrowser.permissions, "request")
    .mockImplementation(async () => false);
  const read = vi.spyOn(fakeBrowser.scripting, "executeScript");
  const base = { name: "test", manifest_version: 3, version: "1" } as const;
  manifest.mockReturnValue({ ...base, permissions: ["activeTab"] });
  expect(await adapter.requestAccess(page)).toBe("needs-grant");
  expect(request).not.toHaveBeenCalled();
  manifest.mockReturnValue({ ...base, permissions: ["activeTab", "tabs"] });
  const result = adapter.requestAccess(page);
  expect(request).toHaveBeenCalledWith({ origins: ["https://news.example.test/*"] });
  expect(await result).toBe("denied");
  expect(read).not.toHaveBeenCalled();
  request.mockImplementation(async () => true);
  read.mockImplementation(async () => [{ frameId: 0, documentId: "active", result: page.title }]);
  expect(await adapter.requestAccess(page)).toBe("granted");
});

test("late queries cannot replace a newer target or revive a closed panel", async () => {
  const adapter = createChromePageAccess();
  for (const event of [fakeBrowser.permissions.onAdded, fakeBrowser.permissions.onRemoved]) {
    vi.spyOn(event, "addListener").mockImplementation(() => undefined);
    vi.spyOn(event, "removeListener").mockImplementation(() => undefined);
  }
  const first = await fakeBrowser.tabs.create({ url: "https://one.test/" });
  const second = await fakeBrowser.tabs.create({ url: "https://two.test/" });
  const late = Promise.withResolvers<(typeof first)[]>();
  const pending = Promise.withResolvers<(typeof first)[]>();
  const query = vi
    .spyOn(fakeBrowser.tabs, "query")
    .mockImplementationOnce(() => late.promise)
    .mockImplementationOnce(async () => [second])
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockImplementationOnce(() => pending.promise);
  const changed = vi.fn();
  const close = adapter.onTargetChange(changed);
  const switchTab = () =>
    fakeBrowser.tabs.onActivated.trigger({ windowId: second.windowId, tabId: second.id ?? 0 });
  switchTab();
  await vi.waitFor(() => expect(adapter.current()?.url).toBe(second.url));
  late.resolve([first]);
  await late.promise;
  expect(adapter.current()?.url).toBe(second.url);
  switchTab();
  await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(null));
  switchTab();
  close();
  pending.resolve([first]);
  await pending.promise;
  switchTab();
  expect(query).toHaveBeenCalledTimes(4);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(adapter.current()).toBeNull();
});
