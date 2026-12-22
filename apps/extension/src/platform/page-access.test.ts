import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { createChromePageAccess } from "./page-access";

const page = { tabId: 8, title: "Local fixture", url: "https://news.example.test/path?secret=1" };

afterEach(() => {
  vi.useRealTimers();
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

test("a stalled reader stops waiting at 15 seconds and drops the navigation listener", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<never>();
  const inject = vi
    .spyOn(fakeBrowser.scripting, "executeScript")
    .mockImplementation(() => pending.promise);
  const result = vi.fn();
  void createChromePageAccess().read(page, new AbortController().signal).then(result);
  await vi.advanceTimersByTimeAsync(14_999);
  expect(result).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(result).toHaveBeenCalledWith({ ok: false, reason: "timeout" });
  expect(fakeBrowser.tabs.onUpdated.hasListeners()).toBe(false);
  pending.reject(new Error("late failure"));
  await vi.advanceTimersByTimeAsync(0);
  expect(inject).toHaveBeenCalledTimes(1);
});

test("abort releases an outstanding read immediately and prevents new injections", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const inject = vi
    .spyOn(fakeBrowser.scripting, "executeScript")
    .mockImplementation(() => new Promise(() => {}));
  const adapter = createChromePageAccess();
  const result = vi.fn();
  void adapter.read(page, controller.signal).then(result);
  controller.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(result).toHaveBeenCalledWith({ ok: false, reason: "cancelled" });
  expect(fakeBrowser.tabs.onUpdated.hasListeners()).toBe(false);
  expect(await adapter.read(page, controller.signal)).toEqual({ ok: false, reason: "cancelled" });
  expect(inject).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

const anchor = { start: "Intro", end: "Body" };

async function highlighting() {
  const active = await fakeBrowser.tabs.create({ url: "https://elsewhere.test/" });
  const source = { ...active, id: page.tabId, active: false, url: `${page.url}#chapter` };
  vi.spyOn(fakeBrowser.tabs, "query").mockImplementation(async () => [active]);
  const get = vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(async () => source);
  const update = vi
    .spyOn(fakeBrowser.tabs, "update")
    .mockImplementation(async () => ({ ...source, active: true }));
  const inject = vi
    .spyOn(fakeBrowser.scripting, "executeScript")
    .mockImplementation(async () => [{ frameId: 0, documentId: "doc-1", result: undefined }]);
  let receive: (message: unknown) => void = () => {};
  const port = {
    disconnect: vi.fn(),
    postMessage: vi.fn(() => receive("shown")),
    onMessage: {
      addListener: (fn: typeof receive) => {
        receive = fn;
      },
      removeListener: vi.fn(),
    },
    onDisconnect: { addListener: vi.fn() },
  };
  const connect = vi
    .spyOn(fakeBrowser.tabs, "connect")
    .mockReturnValue(port as unknown as ReturnType<typeof fakeBrowser.tabs.connect>);
  return {
    adapter: createChromePageAccess(),
    get,
    update,
    source,
    inject,
    connect,
    port,
    receive: (value: unknown) => receive(value),
  };
}

test("a citation activates the source in this window and opens a port to the exact document", async () => {
  const { adapter, update, inject, connect, port } = await highlighting();
  expect(await adapter.highlight(page, "doc-1", anchor)).toBe("shown");
  expect(update).toHaveBeenCalledWith(page.tabId, { active: true });
  expect(update).toHaveBeenCalledBefore(inject);
  expect(inject).toHaveBeenCalledExactlyOnceWith({
    target: { tabId: page.tabId, documentIds: ["doc-1"] },
    files: ["/highlight.js"],
  });
  expect(connect).toHaveBeenCalledWith(page.tabId, {
    documentId: "doc-1",
    name: "sidesloth-highlight",
  });
  expect(port.postMessage).toHaveBeenCalledWith(anchor);
  expect(port.disconnect).not.toHaveBeenCalled();
  inject.mockRejectedValue(new Error("No document with id doc-1"));
  expect(await adapter.highlight(page, "doc-1", anchor)).toBe("gone");
  expect(port.disconnect).toHaveBeenCalledOnce();
  expect(await adapter.highlight(page, null, anchor)).toBe("not-found");
});

test("a moved, closed, unloaded or navigated citation never activates or injects into the wrong page", async () => {
  const { adapter, get, source, update, inject } = await highlighting();
  for (const change of [
    { windowId: source.windowId + 1 },
    { discarded: true },
    { url: "https://other.test/" },
  ]) {
    get.mockImplementationOnce(async () => ({ ...source, ...change }));
    expect(await adapter.highlight(page, "doc-1", anchor)).toBe("gone");
  }
  get.mockRejectedValueOnce(new Error("closed"));
  expect(await adapter.highlight(page, "doc-1", anchor)).toBe("gone");
  expect(update).not.toHaveBeenCalled();
  expect(inject).not.toHaveBeenCalled();
});

test("a current-page highlight is cleared when its own permission is revoked", async () => {
  const { adapter, source, update, port } = await highlighting();
  vi.spyOn(fakeBrowser.tabs, "query").mockImplementation(async () => [{ ...source, active: true }]);
  const removed = vi
    .spyOn(fakeBrowser.permissions.onRemoved, "addListener")
    .mockImplementation(() => {});
  vi.spyOn(fakeBrowser.permissions.onRemoved, "removeListener").mockImplementation(() => {});
  const unsubscribe = adapter.onAccessRevoked(vi.fn());
  const revoke = removed.mock.calls[0]?.[0];
  expect(await adapter.highlight(page, "doc-1", anchor)).toBe("shown");
  expect(update).not.toHaveBeenCalled();
  revoke?.({ origins: ["https://other.test/*"] });
  expect(port.disconnect).not.toHaveBeenCalled();
  revoke?.({ origins: ["https://news.example.test/*"] });
  expect(port.disconnect).toHaveBeenCalledOnce();
  unsubscribe();
});

test("a highlight port is released on a bad reply or timeout", async () => {
  const { adapter, port, receive } = await highlighting();
  vi.useFakeTimers();
  port.postMessage.mockImplementationOnce(() => receive({ status: "shown" }));
  expect(await adapter.highlight(page, "doc-1", anchor)).toBe("gone");
  port.postMessage.mockImplementationOnce(() => {});
  const stalled = adapter.highlight(page, "doc-1", anchor);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await stalled).toBe("gone");
  expect(port.disconnect).toHaveBeenCalledTimes(2);
});

const video = {
  tabId: 8,
  title: "Cold rooms",
  url: "https://www.bilibili.com/video/BV1234567890?p=2",
};
const readVideo = (captions: object) => {
  const inject = vi
    .spyOn(fakeBrowser.scripting, "executeScript")
    .mockImplementation(async (options) => {
      const [file] = "files" in options ? (options.files ?? []) : [];
      const page = { ...snapshot, doc: { ...snapshot.doc, url: video.url } };
      return [{ frameId: 0, documentId: "d", result: file === "/captions.js" ? captions : page }];
    });
  return { inject, read: () => createChromePageAccess().read(video, new AbortController().signal) };
};

test("a video page is read from its captions, with times and the tab's title", async () => {
  const cues = [{ start: 61, end: 64, text: "Seal the frames" }];
  const { inject, read } = readVideo({
    ok: true,
    captions: { title: "", lang: "en", isPrivate: false, cues },
  });
  expect(await read()).toMatchObject({
    ok: true,
    snapshot: {
      documentId: "d",
      doc: {
        url: video.url,
        title: "Cold rooms",
        chunks: [{ text: "Seal the frames", time: { start: 61, end: 64 } }],
      },
    },
  });
  expect(inject).toHaveBeenCalledTimes(1);
  expect(inject.mock.calls[0]?.[0]).toMatchObject({ world: "MAIN" });
});

test("without captions the page's text is read; during an ad the reader is told", async () => {
  for (const reason of ["no-captions", "login-required", "unavailable"])
    expect(await readVideo({ ok: false, reason }).read()).toMatchObject({
      ok: true,
      snapshot: { doc: { chunks: snapshot.doc.chunks } },
    });
  expect(await readVideo({ ok: false, reason: "ad" }).read()).toEqual({ ok: false, reason: "ad" });
});

test("a time citation moves playback only while its tab still plays that video", async () => {
  const { adapter, get, update, source, inject } = await highlighting();
  inject.mockImplementation(async () => [{ frameId: 0, documentId: "d", result: true }]);
  const tab = { ...source, active: false, url: `${video.url}&t=9` };
  get.mockImplementation(async () => tab);
  expect(await adapter.seek(video, video.url, 61)).toBe("shown");
  expect(update).toHaveBeenCalled();
  expect(inject.mock.calls[0]?.[0]).toMatchObject({ args: [expect.any(String), 61] });
  inject.mockClear();
  get.mockImplementation(async () => ({ ...tab, url: video.url.replace("p=2", "p=3") }));
  expect(await adapter.seek(video, video.url, 61)).toBe("gone");
  get.mockImplementation(async () => ({ ...tab, windowId: 99 }));
  expect(await adapter.seek(video, video.url, 61)).toBe("gone");
  expect(inject).not.toHaveBeenCalled();
});

test("the selection script's messages are checked, and a lost document ends the watch once", async () => {
  const adapter = createChromePageAccess();
  let receive: (message: unknown) => void = () => undefined;
  let drop: () => void = () => undefined;
  const disconnect = vi.fn();
  vi.spyOn(fakeBrowser.scripting, "executeScript").mockImplementation(async () => [
    { frameId: 0, documentId: "doc-1", result: undefined },
  ]);
  const connect = vi.spyOn(fakeBrowser.tabs, "connect").mockImplementation(
    () =>
      ({
        disconnect,
        onMessage: {
          addListener: (fn: typeof receive) => {
            receive = fn;
          },
        },
        onDisconnect: {
          addListener: (fn: typeof drop) => {
            drop = fn;
          },
        },
      }) as unknown as ReturnType<typeof fakeBrowser.tabs.connect>,
  );
  const changed = vi.fn();
  adapter.watchSelection(page, changed);
  await vi.waitFor(() =>
    expect(connect).toHaveBeenCalledWith(8, { name: "sidesloth-selection", documentId: "doc-1" }),
  );
  receive({ text: "not a string" });
  receive("x".repeat(6002));
  expect(changed).not.toHaveBeenCalled();
  receive("words");
  expect(changed).toHaveBeenLastCalledWith({ text: "words", documentId: "doc-1" });
  drop();
  drop();
  expect(changed.mock.calls.slice(1)).toEqual([[null]]);

  const stop = adapter.watchSelection(page, changed);
  await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
  stop();
  receive("late");
  expect(disconnect).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenCalledTimes(2);
});
