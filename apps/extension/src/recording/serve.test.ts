import { afterEach, expect, test, vi } from "vitest";
import type { Browser } from "wxt/browser";
import { fakeBrowser as api } from "wxt/testing/fake-browser";
import { claim } from "../platform/page-actor";
import type { Update } from "./protocol";
import { onRecordingGrant, serveRecording } from "./serve";

const inspect = { type: "inspect", windowId: 7 };
const start = { type: "start", fields: ["query", "body", "metrics"], reload: true };
const flush = () => vi.advanceTimersByTimeAsync(0);
const origin = "https://gallery.test";

function panel() {
  const updates: Update[] = [];
  let send = (_: unknown) => {};
  let leave = () => {};
  const port = {
    postMessage: (event: Update) => updates.push(event),
    disconnect: vi.fn(),
    onMessage: {
      addListener: (listener: typeof send) => {
        send = listener;
      },
      removeListener: vi.fn(),
    },
    onDisconnect: {
      addListener: (listener: typeof leave) => {
        leave = listener;
      },
      removeListener: vi.fn(),
    },
  };
  serveRecording(port as unknown as Browser.runtime.Port);
  return { updates, send, leave, last: () => updates.at(-1) };
}

function setup(url = `${origin}/gallery`) {
  vi.useFakeTimers();
  const tab = {
    id: 35,
    active: true,
    windowId: 7,
    url,
    status: "complete",
    incognito: false,
  } as Browser.tabs.Tab;
  const state = { documentId: "first", allowed: true, sensitive: false };
  vi.spyOn(api.windows, "get").mockImplementation(
    async () => ({ type: "normal", id: 7 }) as Browser.windows.Window,
  );
  vi.spyOn(api.tabs, "query").mockImplementation(async () => [{ ...tab }]);
  vi.spyOn(api.tabs, "get").mockImplementation(async () => ({ ...tab }));
  const reload = vi.spyOn(api.tabs, "reload").mockImplementation(async () => {});
  vi.spyOn(api.permissions, "contains").mockImplementation(async () => state.allowed);
  const inject = vi
    .spyOn(api.scripting, "executeScript")
    .mockImplementation(async () => [
      { frameId: 0, documentId: state.documentId, result: state.sensitive ? "sensitive" : "ready" },
    ]);
  // fake-browser has no implementation for these events.
  for (const event of [
    api.tabs.onReplaced,
    api.tabs.onDetached,
    api.permissions.onRemoved,
    api.webRequest.onBeforeRequest,
    api.webRequest.onSendHeaders,
    api.webRequest.onCompleted,
    api.webRequest.onBeforeRedirect,
    api.webRequest.onErrorOccurred,
  ]) {
    const listeners = new Set<unknown>();
    vi.spyOn(event, "addListener").mockImplementation((listener: unknown) => {
      listeners.add(listener);
    });
    vi.spyOn(event, "removeListener").mockImplementation((listener: unknown) => {
      listeners.delete(listener);
    });
    vi.spyOn(event, "hasListeners").mockImplementation(() => listeners.size > 0);
  }
  const before = vi.mocked(api.webRequest.onBeforeRequest.addListener);
  const headers = vi.mocked(api.webRequest.onSendHeaders.addListener);
  const ping = vi
    .spyOn(api.runtime, "getPlatformInfo")
    .mockImplementation(
      async () =>
        ({ os: "win", arch: "x86-64", nacl_arch: "x86-64" }) as Browser.runtime.PlatformInfo,
    );
  const connection = panel();
  connection.send(inspect);
  return { ...connection, tab, state, reload, before, inject, headers, ping };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  api.reset();
});

test("a fresh grant invalidates even an earlier offer, without a reload or observation", async () => {
  const { send, last, before, reload } = setup();
  await flush();
  expect(last()?.type).toBe("ready");
  onRecordingGrant({ permissions: ["webRequest"] });
  await flush();
  send(start);
  await flush();
  expect(last()).toEqual({ type: "error", reason: "restart" });
  expect(reload).not.toHaveBeenCalled();
  expect(before).not.toHaveBeenCalled();
});

test("the request limit ends observation immediately, keeping the pending calls incomplete", async () => {
  const { send, last, before } = setup();
  await flush();
  send({ ...start, reload: false });
  await flush();
  const listener = before.mock.calls[0]?.[0];
  for (let n = 0; n < 501; n++)
    listener?.({
      tabId: 35,
      frameId: 0,
      parentFrameId: -1,
      type: "xmlhttprequest",
      method: "GET",
      requestId: String(n),
      timeStamp: n,
      initiator: origin,
      url: `${origin}/api/list?page=2`,
      documentId: "first",
    });
  const end = last();
  expect(end?.type === "result" && end.reason).toBe("limit");
  expect(end?.type === "result" && end.rows).toHaveLength(500);
  expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test("a duplicate click cannot refresh twice or mix the old page into the new timeline", async () => {
  const { last, send, state, reload, before, headers, tab } = setup();
  await flush();
  expect(last()).toEqual({ type: "ready", origin, reloadAllowed: true });
  expect(before).not.toHaveBeenCalled();
  send(start);
  send(start);
  await flush();
  expect(reload).toHaveBeenCalledTimes(1);
  expect(before).toHaveBeenCalledBefore(reload);
  expect(headers).not.toHaveBeenCalled();
  expect(last()).toEqual({ type: "preparing" });
  const listener = before.mock.calls[0]?.[0];
  const request = {
    tabId: tab.id,
    frameId: 0,
    parentFrameId: -1,
    type: "xmlhttprequest",
    method: "GET",
    requestId: "r",
    timeStamp: 10,
    initiator: origin,
    url: `${origin}/api/list?page=2`,
    documentId: "first",
  } as Browser.webRequest.OnBeforeRequestDetails;
  listener?.(request);
  state.documentId = "second";
  await api.tabs.onUpdated.trigger(35, { status: "complete" }, tab);
  await flush();
  expect(last()).toEqual({ type: "live", count: 0 });
  listener?.(request);
  listener?.({ ...request, documentId: "second" });
  send({ type: "stop" });
  listener?.({ ...request, documentId: "second" });
  expect(last()).toMatchObject({
    type: "result",
    reason: "stopped",
    rows: [{ query: { page: 2 }, status: "incomplete" }],
  });
  expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(false);
});

test.each([
  "https://paypal.com/pay",
  "https://login.example.test/",
  "https://example.test/account/oauth2/authorize",
  "https://example.test/#/checkout",
])("refuses sensitive page %s without observing", async (url) => {
  const { last, before } = setup(url);
  await flush();
  expect(last()).toEqual({ type: "error", reason: "sensitive" });
  expect(before).not.toHaveBeenCalled();
});

test.each(["permission", "document", "sensitive", "schema", "occupied", "video"])(
  "no reload or observation after %s conflict",
  async (conflict) => {
    const { send, last, before, state, reload } = setup(
      conflict === "video" ? "https://www.youtube.com/watch?v=abcdefghijk" : undefined,
    );
    await flush();
    expect(last()).toMatchObject({ type: "ready", reloadAllowed: conflict !== "video" });
    const owner = new AbortController();
    if (conflict === "permission") state.allowed = false;
    if (conflict === "document") state.documentId = "replacement";
    if (conflict === "sensitive") state.sensitive = true;
    if (conflict === "occupied") expect(claim(35, owner.signal)).toBe(true);
    send(conflict === "schema" ? { ...start, fields: ["schema"] } : start);
    await flush();
    owner.abort();
    expect(last()?.type).toBe("error");
    expect(before).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  },
);

test.each(["revocation", "all hosts", "close panel", "move", "timeout", "navigation", "discard"])(
  "stops on %s; releases lock, timers and listeners",
  async (action) => {
    const { send, last, leave, before, headers, ping, tab } = setup();
    await flush();
    send({ ...start, reload: false, fields: ["requestHeaders"] });
    await flush();
    expect(last()?.type).toBe("live");
    expect(before.mock.calls[0]?.[2] ?? []).toEqual([]);
    expect(headers).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(35_000);
    expect(ping).toHaveBeenCalledOnce();
    expect(last()?.type).toBe("live");
    if (action === "revocation")
      vi.mocked(api.permissions.onRemoved.addListener).mock.calls[0]?.[0]({
        permissions: ["webRequest"],
      });
    if (action === "all hosts")
      vi.mocked(api.permissions.onRemoved.addListener).mock.calls[0]?.[0]({
        origins: ["<all_urls>"],
      });
    if (action === "move")
      vi.mocked(api.tabs.onDetached.addListener).mock.calls[0]?.[0](35, {
        oldWindowId: 7,
        oldPosition: 0,
      });
    if (action === "navigation") await api.tabs.onUpdated.trigger(35, { status: "loading" }, tab);
    if (action === "timeout") await vi.advanceTimersByTimeAsync(565_000);
    if (action === "close panel") leave();
    if (action === "discard") send({ type: "discard" });
    expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(false);
    expect(api.webRequest.onSendHeaders.hasListeners()).toBe(false);
    expect(api.webRequest.onCompleted.hasListeners()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    const owner = new AbortController();
    expect(claim(35, owner.signal)).toBe(true);
    owner.abort();
    if (action === "discard" || action === "close panel") expect(last()?.type).not.toBe("result");
    else
      expect(last()).toMatchObject({
        type: "result",
        reason:
          action === "timeout"
            ? "timeout"
            : ["move", "navigation"].includes(action)
              ? "changed"
              : "revoked",
      });
  },
);

test("closing during an outstanding probe cancels preparation, even if the probe returns late", async () => {
  const { send, leave, reload, before, inject } = setup();
  await flush();
  let release = () => {};
  inject.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve([{ documentId: "first", frameId: 0, result: "ready" }]);
      }),
  );
  send(start);
  await flush();
  leave();
  release();
  await flush();
  expect(reload).not.toHaveBeenCalled();
  expect(before).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
