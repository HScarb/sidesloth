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
  read.mockImplementation(async () => [{ frameId: 0, documentId: "current", result: true }]);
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

test("a site request asks for the visible origin synchronously and respects denial", async () => {
  const adapter = createChromePageAccess();
  const request = vi
    .spyOn(fakeBrowser.permissions, "request")
    .mockImplementation(async () => false);
  const read = vi.spyOn(fakeBrowser.scripting, "executeScript");
  const result = adapter.requestAccess(page);
  expect(request).toHaveBeenCalledWith({ origins: ["https://news.example.test/*"] });
  expect(await result).toBe("denied");
  expect(read).not.toHaveBeenCalled();
  request.mockImplementation(async () => true);
  read.mockImplementation(async () => [{ frameId: 0, documentId: "active", result: true }]);
  expect(await adapter.requestAccess(page)).toBe("granted");
});

test("late queries cannot replace a newer target or revive a closed panel", async () => {
  const adapter = createChromePageAccess();
  for (const event of [
    fakeBrowser.permissions.onAdded,
    fakeBrowser.permissions.onRemoved,
    fakeBrowser.runtime.onConnect,
  ]) {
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
  // Not awaited: each switch races the queries the test resolves by hand.
  const switchTab = () =>
    void fakeBrowser.tabs.onActivated.trigger({ windowId: second.windowId, tabId: second.id ?? 0 });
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

const snapshot = {
  ok: true,
  doc: {
    snapshotId: "0123456789abcdef",
    url: page.url,
    title: page.title,
    lang: "en",
    byline: null,
    published: null,
    chunks: [
      {
        id: "c1",
        headings: ["Intro"],
        text: "## Intro\n\nBody",
        anchor: { start: "Intro", end: "Body" },
      },
    ],
    chars: 14,
    scope: "full",
    truncated: false,
  },
};

test("the access check injects a one-line probe, never the reader", async () => {
  const adapter = createChromePageAccess();
  const inject = vi
    .spyOn(fakeBrowser.scripting, "executeScript")
    .mockImplementation(async () => [{ frameId: 0, documentId: "doc", result: true }]);
  expect(await adapter.access(page)).toBe("granted");
  const [options] = inject.mock.calls[0] ?? [];
  expect(options).toMatchObject({ target: { tabId: page.tabId }, func: expect.any(Function) });
  expect(options).not.toHaveProperty("files");
  inject.mockImplementation(async () => [{ frameId: 0, documentId: "doc", result: "spoofed" }]);
  expect(await adapter.access(page)).toBe("denied");
});

test("a read returns the validated snapshot and the document it came from", async () => {
  const adapter = createChromePageAccess();
  const inject = vi
    .spyOn(fakeBrowser.scripting, "executeScript")
    .mockImplementation(async () => [{ frameId: 0, documentId: "doc-1", result: snapshot }]);
  const result = await adapter.read(page, new AbortController().signal);
  expect(inject).toHaveBeenCalledWith({ target: { tabId: page.tabId }, files: ["/reader.js"] });
  expect(result).toEqual({ ok: true, snapshot: { doc: snapshot.doc, documentId: "doc-1" } });
});

test("a navigation, a cancel, an empty page or a malformed result never yields a snapshot", async () => {
  const adapter = createChromePageAccess();
  const inject = vi.spyOn(fakeBrowser.scripting, "executeScript");
  const respond = (result: unknown, before?: () => void) =>
    inject.mockImplementationOnce(async () => {
      before?.();
      return [{ frameId: 0, documentId: "doc-1", result }];
    });
  const signal = () => new AbortController().signal;

  respond(snapshot, () =>
    fakeBrowser.tabs.onUpdated.trigger(page.tabId, { status: "loading" }, {} as never),
  );
  expect(await adapter.read(page, signal())).toEqual({ ok: false, reason: "navigated" });
  respond(snapshot, () =>
    fakeBrowser.tabs.onUpdated.trigger(page.tabId, { url: "https://x.test/" }, {} as never),
  );
  expect(await adapter.read(page, signal())).toEqual({ ok: false, reason: "navigated" });
  respond(snapshot, () =>
    fakeBrowser.tabs.onUpdated.trigger(page.tabId + 1, { status: "loading" }, {} as never),
  );
  expect((await adapter.read(page, signal())).ok).toBe(true);
  respond({ ...snapshot, doc: { ...snapshot.doc, url: "https://elsewhere.test/" } });
  expect(await adapter.read(page, signal())).toEqual({ ok: false, reason: "navigated" });

  const controller = new AbortController();
  respond(snapshot, () => controller.abort());
  expect(await adapter.read(page, controller.signal)).toEqual({ ok: false, reason: "cancelled" });
  respond({ ok: false, reason: "empty" });
  expect(await adapter.read(page, signal())).toEqual({ ok: false, reason: "empty" });
  respond({ ok: true, doc: { title: "missing fields" } });
  expect(await adapter.read(page, signal())).toEqual({ ok: false, reason: "injection-failed" });

  inject.mockRejectedValueOnce(new Error("Cannot access contents of the page"));
  inject.mockRejectedValueOnce(new Error("Cannot access contents of the page"));
  expect(await adapter.read(page, signal())).toEqual({ ok: false, reason: "no-access" });
  expect(await adapter.read({ ...page, url: "chrome://settings/" }, signal())).toEqual({
    ok: false,
    reason: "no-access",
  });
});

test("a highlight goes to the document the snapshot came from, and a vanished document is gone", async () => {
  const adapter = createChromePageAccess();
  const anchor = { start: "Intro", end: "Body" };
  const inject = vi
    .spyOn(fakeBrowser.scripting, "executeScript")
    .mockImplementation(async (options) =>
      "func" in options && options.func
        ? [{ frameId: 0, documentId: "doc-1", result: "shown" }]
        : [],
    );
  expect(await adapter.highlight(page, "doc-1", anchor)).toBe("shown");
  for (const [options] of inject.mock.calls) {
    expect(options.target).toEqual({ tabId: page.tabId, documentIds: ["doc-1"] });
  }
  expect(inject.mock.calls[1]?.[0]).toMatchObject({ args: ["sidesloth.highlight", anchor] });

  inject.mockImplementation(async (options) =>
    "func" in options && options.func
      ? [{ frameId: 0, documentId: "doc-1", result: "missing" }]
      : [],
  );
  expect(await adapter.highlight(page, "doc-1", anchor)).toBe("gone");
  inject.mockRejectedValue(new Error("No document with id doc-1"));
  expect(await adapter.highlight(page, "doc-1", anchor)).toBe("gone");
  expect(await adapter.highlight(page, null, anchor)).toBe("not-found");
});
