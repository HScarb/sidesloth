import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { openSetup } from "./open-options";

const source = { tabId: 3, url: "https://news.test/private", title: "Private title" };
const page = "chrome-extension://example/options.html";

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

async function start(otherWindow = false) {
  const tab = {
    ...(await fakeBrowser.tabs.create({ url: source.url })),
    active: true,
    id: 3,
    windowId: 1,
  };
  const settings = {
    ...tab,
    active: false,
    id: 5,
    url: `${page}#/data`,
    windowId: otherWindow ? 2 : 1,
  };
  const opened = { ...settings, active: true, windowId: 1, id: otherWindow ? 6 : 5 };
  vi.spyOn(fakeBrowser.runtime, "getURL").mockReturnValue(page);
  vi.spyOn(fakeBrowser.tabs, "query").mockImplementation(async () => [tab, settings]);
  const get = vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(async () => tab);
  const probe = vi
    .spyOn(fakeBrowser.scripting, "executeScript")
    .mockImplementation(async () => [{ frameId: 0, documentId: "original", result: true }]);
  const update = vi
    .spyOn(fakeBrowser.tabs, "update")
    .mockImplementation(async (id) => (id === tab.id ? tab : opened));
  const create = vi.spyOn(fakeBrowser.tabs, "create").mockImplementation(async () => opened);
  const controller = new AbortController();
  const result = openSetup(source, controller.signal);
  await vi.waitFor(() => expect(fakeBrowser.tabs.onUpdated.hasListeners()).toBe(true));
  const url = otherWindow ? create.mock.calls[0]?.[0].url : update.mock.calls[0]?.[1]?.url;
  expect(url).toMatch(
    /^chrome-extension:\/\/example\/options.html#\/models\/connect\/[0-9a-f-]{36}$/,
  );
  const done = url?.replace("/connect/", "/return/") ?? "";
  const finish = async (windowId = 1) => {
    await fakeBrowser.tabs.onUpdated.trigger(
      opened.id,
      { url: done },
      { ...opened, windowId, url: done },
    );
    const outcome = await result;
    expect(fakeBrowser.tabs.onUpdated.hasListeners()).toBe(false);
    expect(fakeBrowser.tabs.onRemoved.hasListeners()).toBe(false);
    return outcome;
  };
  return { tab, update, create, get, probe, controller, result, finish };
}

test.each([false, true])(
  "setup reuses only this window's settings and returns to its original document (other window: %s)",
  async (other) => {
    const { update, create, finish } = await start(other);
    if (other) expect(create).toHaveBeenCalledWith(expect.objectContaining({ windowId: 1 }));
    else expect(update).toHaveBeenCalledWith(5, expect.objectContaining({ active: true }));
    expect(await finish()).toBe("returned");
    expect(update).toHaveBeenLastCalledWith(3, { active: true });
  },
);

test.each(["closed", "moved", "reloaded", "navigated", "settings moved"])(
  "no return on the wrong document or window: %s",
  async (reason) => {
    const { tab, update, get, probe, finish } = await start();
    if (reason === "closed") get.mockRejectedValue(new Error("closed"));
    if (reason === "moved") get.mockImplementation(async () => ({ ...tab, windowId: 2 }));
    if (reason === "navigated")
      get.mockImplementation(async () => ({ ...tab, url: `${source.url}#next` }));
    if (reason === "reloaded")
      probe.mockImplementation(async () => [
        { frameId: 0, documentId: "replacement", result: true },
      ]);
    expect(await finish(reason === "settings moved" ? 2 : 1)).toBe("changed");
    expect(update).not.toHaveBeenCalledWith(3, expect.anything());
  },
);

test("closing the panel releases the return token and both tab listeners", async () => {
  const { controller, result, update } = await start();
  controller.abort();
  await result;
  expect(fakeBrowser.tabs.onUpdated.hasListeners()).toBe(false);
  expect(fakeBrowser.tabs.onRemoved.hasListeners()).toBe(false);
  expect(update).not.toHaveBeenCalledWith(3, expect.anything());
});
