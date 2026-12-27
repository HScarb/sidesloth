import { afterEach, expect, test, vi } from "vitest";
import type { Browser } from "wxt/browser";
import { fakeBrowser as api } from "wxt/testing/fake-browser";
import { claim } from "../platform/page-actor";
import type { Recording } from "./archive";
import { createCapture } from "./capture";
import type { Update } from "./protocol";
import { consumeOffer, discardManual, serveRecording } from "./serve";

const inspect = { type: "inspect", windowId: 7 };
const start = { type: "start", fields: ["query", "body", "metrics"], reload: true };
const flush = () => vi.advanceTimersByTimeAsync(0);
const origin = "https://gallery.test";

function panel(save?: (record: Recording) => Promise<void>) {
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
  serveRecording(port as unknown as Browser.runtime.Port, save);
  return { updates, send, leave, last: () => updates.at(-1) };
}

function setup(url = `${origin}/gallery`, save?: (record: Recording) => Promise<void>) {
  vi.useFakeTimers();
  const tab = {
    id: 35,
    active: true,
    windowId: 7,
    url,
    status: "complete",
    incognito: false,
  } as Browser.tabs.Tab;
  const state = { documentId: "first", allowed: true };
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
      { frameId: 0, documentId: state.documentId, result: "ready" },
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
  const connection = panel(save);
  connection.send(inspect);
  return { ...connection, tab, state, reload, before, inject, headers, ping };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  api.reset();
});

function token(update?: Update) {
  if (update?.type !== "ready" || !update.token) throw new Error("missing offer");
  return update.token;
}

test("each panel gets a one-use offer, invalidated by disconnect or a manual start", async () => {
  const first = setup();
  const other = panel();
  const manual = panel();
  other.send(inspect);
  manual.send(inspect);
  await flush();
  const a = token(first.last());
  const b = token(other.last());
  const c = token(manual.last());
  expect(new Set([a, b, c]).size).toBe(3);
  first.leave();
  expect(consumeOffer(a)).toBeUndefined();
  expect(consumeOffer(b)).toMatchObject({ tabId: 35, windowId: 7, documentId: "first", origin });
  expect(consumeOffer(b)).toBeUndefined();
  other.send(start);
  manual.send({ ...start, reload: false });
  expect(consumeOffer(c)).toBeUndefined();
  await flush();
  expect(first.reload).not.toHaveBeenCalled();
  expect(manual.last()?.type).toBe("live");
  manual.leave();
});

test("manual stop saves once with the original conversation before returning the result", async () => {
  setup().leave();
  const { promise, resolve } = Promise.withResolvers<void>();
  const save = vi.fn((_record: Recording) => promise);
  const { last, send } = panel(save);
  send({ ...inspect, conversationId: "source" });
  await flush();
  send({ ...start, reload: false });
  await flush();
  send({ type: "stop" });
  send({ type: "stop" });
  expect(save).toHaveBeenCalledOnce();
  const record = save.mock.calls[0]?.[0];
  expect(record).toEqual({
    id: expect.any(String),
    createdAt: expect.any(Number),
    fields: start.fields,
    origin,
    conversationId: "source",
    reason: "stopped",
    rows: [],
  });
  expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(false);
  expect(last()?.type).toBe("live");
  resolve();
  await flush();
  expect(last()).toEqual({ type: "result", rows: [], reason: "stopped", savedId: record?.id });
});

test("a failed timeout save leaves local results available without a saved id", async () => {
  const { last, send } = setup(undefined, async () => {
    throw new Error("PRIVATE");
  });
  await flush();
  send({ ...start, reload: false });
  await flush();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(last()).toEqual({ type: "result", rows: [], reason: "timeout", saveFailed: true });
});

test("clearing stops live manual work and invalidates other offers without saving", async () => {
  const first = setup();
  const save = vi.fn(async () => {});
  const manual = panel(save);
  manual.send(inspect);
  await flush();
  const a = token(first.last());
  manual.send({ ...start, reload: false });
  await flush();
  expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(true);
  discardManual();
  manual.send({ type: "stop" });
  expect(consumeOffer(a)).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
  expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

async function offer() {
  const fixture = setup();
  await flush();
  const page = consumeOffer(token(fixture.last()));
  fixture.leave();
  if (!page) throw new Error("no target");
  return { ...fixture, page, end: vi.fn(), owner: new AbortController() };
}

const request = (requestId: string, documentId = "first") => ({
  requestId,
  documentId,
  tabId: 35,
  frameId: 0,
  parentFrameId: -1,
  type: "xmlhttprequest" as const,
  method: "POST",
  timeStamp: 100,
  initiator: origin,
  url: `${origin}/api/list?page=2`,
  requestBody: { formData: { page: ["3"] } },
});

test("automatic limit saves only the selected facts, without an implicit conversation", async () => {
  const save = vi.fn(async (_record: Recording) => {});
  const { send, before, last } = setup(undefined, save);
  await flush();
  send({ ...start, reload: false, fields: [] });
  await flush();
  for (let i = 0; i < 500; i++) before.mock.calls[0]?.[0](request(String(i)));
  await flush();
  const record = save.mock.calls[0]?.[0];
  expect(save).toHaveBeenCalledOnce();
  expect(record).not.toHaveProperty("conversationId");
  expect(record?.rows).toHaveLength(500);
  expect(record?.rows[0]).toEqual({
    format: 2,
    phase: "operation",
    method: "POST",
    path: "/api/list",
    at: 0,
    status: "incomplete",
  });
  expect(last()).toMatchObject({ type: "result", reason: "limit", savedId: record?.id });
});

test.each(["requestHeaders", "responseHeaders"])(
  "%s can end capture before the next request",
  async (field) => {
    const save = vi.fn(async (_record: Recording) => {});
    const { send, before, headers, last } = setup(undefined, save);
    await flush();
    send({ ...start, reload: false, fields: [field] });
    await flush();
    const e = {
      ...request("large"),
      documentLifecycle: "active" as const,
      frameType: "outermost_frame" as const,
    };
    const startRequest = before.mock.calls[0]?.[0];
    startRequest?.(e);
    const large = [{ name: "X-Test", value: "x".repeat(5 * 1024 * 1024) }];
    if (field === "requestHeaders") headers.mock.calls[0]?.[0]({ ...e, requestHeaders: large });
    else
      vi.mocked(api.webRequest.onCompleted.addListener).mock.calls[0]?.[0]({
        ...e,
        statusCode: 200,
        statusLine: "OK",
        fromCache: false,
        responseHeaders: large,
      });
    startRequest?.(request("late"));
    await flush();
    expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(false);
    expect(save).toHaveBeenCalledOnce();
    expect(last()).toMatchObject({
      type: "result",
      reason: "limit",
      rows: [{ status: "incomplete" }],
    });
    expect(save.mock.calls[0]?.[0].rows[0]).not.toHaveProperty(field);
  },
);

test("agent shares the run claim, reloads once, and resumes with upgraded fields only after a gap", async () => {
  const { page, end, owner, before, reload, tab, state, ping } = await offer();
  const capture = createCapture(page, ["query"], true, end);
  expect(capture.upgrade(["query", "body"])).toBe(false);
  const ready = capture.start(owner.signal);
  await flush();
  expect(await capture.start(owner.signal)).toBe(false);
  expect(reload).toHaveBeenCalledOnce();
  expect(before.mock.calls[0]?.[2]).toEqual([]);
  const early = before.mock.calls[0]?.[0];
  early?.(request("early", "second"));
  state.documentId = "second";
  await api.tabs.onUpdated.trigger(35, { status: "complete" }, tab);
  expect(await ready).toBe(true);
  expect(capture.page.documentId).toBe("second");
  expect(claim(35, owner.signal)).toBe(true);
  expect(capture.upgrade(["query", "body"])).toBe(false);
  capture.step(1);
  early?.(request("pending", "second"));
  expect(capture.rows).toHaveLength(1);
  expect(capture.rows[0]).not.toHaveProperty("body");
  capture.pause();
  owner.abort();
  expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(false);
  await vi.advanceTimersByTimeAsync(35_000);
  expect(ping).not.toHaveBeenCalled();
  expect(capture.upgrade(["body"])).toBe(false);
  // @ts-expect-error An unsupported field must also be rejected at runtime.
  expect(capture.upgrade(["query", "schema"])).toBe(false);
  expect(capture.upgrade(["query", "query"])).toBe(false);
  expect(capture.upgrade(["query", "body"])).toBe(true);
  expect(capture.fields).toEqual(["query", "body"]);
  const next = new AbortController();
  expect(await capture.start(next.signal)).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
  expect(before.mock.calls[1]?.[2]).toEqual(["requestBody"]);
  early?.(request("stale", "second"));
  const completed = vi.mocked(api.webRequest.onCompleted.addListener).mock.calls;
  capture.step(2);
  const current = request("new", "second");
  before.mock.calls[1]?.[0](current);
  const response: Browser.webRequest.OnCompletedDetails = {
    ...current,
    statusCode: 200,
    statusLine: "HTTP/1.1 200 OK",
    fromCache: false,
    documentLifecycle: "active",
    frameType: "outermost_frame",
  };
  completed[0]?.[0](response);
  expect(capture.rows[1]?.status).toBe("incomplete");
  completed[1]?.[0](response);
  expect(capture.stop()).toMatchObject([
    { segment: 1, status: "incomplete", query: "?page=2" },
    { segment: 2, step: 2, status: 200, body: [["page", "3"]] },
  ]);
  next.abort();
  expect(end).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test.each(["revoked", "navigation", "closed", "timeout", "occupied", "document", "permission"])(
  "paused agent still stops exactly once on %s, and cannot be restarted",
  async (cause) => {
    const { page, end, owner, tab, state, before } = await offer();
    const capture = createCapture(page, [], false, end);
    expect(await capture.start(owner.signal)).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    owner.abort();
    expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(false);
    const other = new AbortController();
    expect(claim(35, other.signal)).toBe(true);
    if (cause !== "occupied") other.abort();
    if (cause === "revoked")
      vi.mocked(api.permissions.onRemoved.addListener).mock.calls[0]?.[0]({
        origins: ["<all_urls>"],
      });
    if (cause === "navigation") await api.tabs.onUpdated.trigger(35, { status: "loading" }, tab);
    if (cause === "closed")
      await api.tabs.onRemoved.trigger(35, { windowId: 7, isWindowClosing: false });
    if (cause === "timeout") await vi.advanceTimersByTimeAsync(595_000);
    if (cause === "document") state.documentId = "unexpected";
    if (cause === "permission") state.allowed = false;
    const resume = new AbortController();
    expect(await capture.start(resume.signal)).toBe(false);
    resume.abort();
    other.abort();
    expect(end).toHaveBeenCalledOnce();
    if (cause === "timeout") expect(end).toHaveBeenCalledWith("timeout");
    if (cause === "revoked" || cause === "permission") expect(end).toHaveBeenCalledWith("revoked");
    expect(capture.upgrade(["query"])).toBe(false);
    expect(before).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("an activation during the initial probe cancels the reload", async () => {
  const { page, owner, reload, before, inject } = await offer();
  const capture = createCapture(page, [], true, vi.fn());
  const held = Promise.withResolvers<void>();
  inject.mockImplementationOnce(async () => {
    await held.promise;
    return [{ documentId: "first", frameId: 0, result: "ready" }];
  });
  const ready = capture.start(owner.signal);
  await flush();
  await api.tabs.onActivated.trigger({ windowId: 7, tabId: 36 });
  held.resolve();
  await flush();
  owner.abort();
  expect(await ready).toBe(false);
  expect(reload).not.toHaveBeenCalled();
  expect(before).not.toHaveBeenCalled();
});

test("an agent uses runtime keepalive and resumes on the same now-background tab", async () => {
  const { page, owner, tab, ping } = await offer();
  const capture = createCapture(page, [], false, vi.fn());
  expect(await capture.start(owner.signal)).toBe(true);
  await vi.advanceTimersByTimeAsync(35_000);
  owner.abort();
  tab.active = false;
  vi.mocked(api.tabs.query).mockImplementation(async () => [{ ...tab, active: true, id: 36 }]);
  const next = new AbortController();
  const ready = await capture.start(next.signal);
  capture.stop();
  next.abort();
  expect(ready).toBe(true);
  expect(ping).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test("the request limit is shared by all agent segments", async () => {
  const { page, end, owner, before } = await offer();
  const capture = createCapture(page, [], false, end);
  expect(await capture.start(owner.signal)).toBe(true);
  for (let n = 0; n < 499; n++) before.mock.calls[0]?.[0](request(String(n)));
  owner.abort();
  const next = new AbortController();
  expect(await capture.start(next.signal)).toBe(true);
  before.mock.calls[1]?.[0](request("last"));
  before.mock.calls[1]?.[0](request("late"));
  expect(end).toHaveBeenCalledExactlyOnceWith("limit");
  expect(capture.stop()).toHaveLength(500);
  next.abort();
  expect(vi.getTimerCount()).toBe(0);
});

test("a legacy restart flag cannot block inspection or an explicitly confirmed start", async () => {
  await api.storage.session.set({ "recording:restart": true });
  const { send, last, before, reload, leave } = setup();
  await flush();
  expect(last()?.type).toBe("ready");
  expect(before).not.toHaveBeenCalled();
  send({ ...start, reload: false });
  await flush();
  expect(last()?.type).toBe("live");
  expect(before).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
  leave();
});

test("missing site access rejects inspection before injection or observation", async () => {
  const { state, last, inject, before, reload } = setup();
  state.allowed = false;
  await flush();
  expect(last()).toEqual({ type: "error", reason: "permission" });
  expect(inject).not.toHaveBeenCalled();
  expect(before).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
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
  expect(last()).toEqual({
    type: "ready",
    origin,
    reloadAllowed: true,
    tabId: 35,
    documentId: "first",
    token: expect.any(String),
  });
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
  expect(last()).toMatchObject({ type: "live", count: 0, origin });
  listener?.(request);
  listener?.({ ...request, documentId: "second" });
  send({ type: "stop" });
  listener?.({ ...request, documentId: "second" });
  expect(last()).toMatchObject({
    type: "result",
    reason: "stopped",
    rows: [{ query: "?page=2", status: "incomplete" }],
  });
  expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(false);
});

test.each([
  "https://paypal.com/",
  "https://login.example.test/",
  "https://example.test/account/oauth2/authorize",
  "https://example.test/#/checkout",
  "https://example.test/items?code=123",
  "https://example.test/search?q=100%",
])("records %s only after confirmation regardless of URL keywords", async (url) => {
  const { last, before, send } = setup(url);
  await flush();
  expect(last()).toMatchObject({ type: "ready" });
  expect(before).not.toHaveBeenCalled();
  send({ ...start, reload: false });
  await flush();
  expect(last()).toMatchObject({ type: "live" });
  expect(before).toHaveBeenCalledOnce();
  send({ type: "stop" });
});

test("recording continues after a same-document checkout route change", async () => {
  const { send, last, tab, before } = setup();
  await flush();
  send({ ...start, reload: false });
  await flush();
  tab.url = `${origin}/gallery#/checkout`;
  await api.tabs.onUpdated.trigger(35, { url: tab.url }, tab);
  await flush();
  expect(last()).toMatchObject({ type: "live", switching: false });
  before.mock.calls.at(-1)?.[0](request("after"));
  send({ type: "stop" });
  expect(last()).toMatchObject({ type: "result", reason: "stopped", rows: [{ method: "POST" }] });
});

test.each(["permission", "document", "schema", "occupied", "video"])(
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
    if (conflict === "occupied") expect(claim(35, owner.signal)).toBe(true);
    send(conflict === "schema" ? { ...start, fields: ["schema"] } : start);
    await flush();
    owner.abort();
    expect(last()?.type).toBe("error");
    expect(before).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  },
);

test("one recording follows the original tab across links, reloads and back", async () => {
  const save = vi.fn(async (_record: Recording) => {});
  const { send, tab, state, last, before, reload } = setup(undefined, save);
  await flush();
  send({ ...start, reload: false });
  await flush();
  const other = "https://other.test:8443";
  const old = before.mock.calls[0]?.[0];
  old?.(request("pending"));
  tab.active = false;
  await api.tabs.onActivated.trigger({ windowId: 7, tabId: 36 });
  await api.tabs.onUpdated.trigger(36, { status: "loading" }, { ...tab, id: 36 });
  expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(true);
  for (const [i, site] of [origin, origin, other, origin].entries()) {
    tab.status = "loading";
    await api.tabs.onUpdated.trigger(35, { status: "loading" }, tab);
    expect(last()).toMatchObject({ type: "live", count: i + 1, switching: true });
    expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(false);
    old?.(request("late"));
    tab.status = "complete";
    tab.url = `${site}/items`;
    state.documentId = `page-${i}`;
    await api.tabs.onUpdated.trigger(35, { status: "complete", url: tab.url }, tab);
    await flush();
    expect(last()).toMatchObject({ type: "live", count: i + 1, origin: site });
    const latest = before.mock.calls.at(-1);
    expect(latest?.[1]).toMatchObject({ tabId: 35, urls: [`https://${new URL(site).hostname}/*`] });
    const current = {
      ...request("pending", state.documentId),
      initiator: site,
      url: `${site}/api/list`,
      timeStamp: 101 + i,
    };
    latest?.[0]({ ...current, url: "https://third.test/api/list" });
    latest?.[0]({ ...current, documentId: "first" });
    latest?.[0](current);
    expect(save).not.toHaveBeenCalled();
  }
  send({ type: "stop" });
  await flush();
  expect(reload).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledOnce();
  const record = save.mock.calls[0]?.[0];
  expect(record?.origin).toBe(origin);
  expect(record?.rows.map((row) => [row.origin, row.at])).toEqual([
    [undefined, 0],
    [undefined, 1],
    [undefined, 2],
    [other, 3],
    [undefined, 4],
  ]);
  expect(vi.getTimerCount()).toBe(0);
});

test.each(["next", "stop", "revoke"])("a late navigation probe cannot undo %s", async (action) => {
  const { send, last, tab, state, inject, before } = setup();
  await flush();
  send({ ...start, reload: false });
  await flush();
  const held = Promise.withResolvers<void>();
  inject.mockImplementationOnce(async () => {
    await held.promise;
    return [{ frameId: 0, documentId: "second", result: "ready" }];
  });
  tab.url = "https://second.test/list";
  await api.tabs.onUpdated.trigger(35, { url: tab.url }, tab);
  await flush();
  expect(last()).toMatchObject({ type: "live", switching: true });
  if (action === "next") {
    state.documentId = "third";
    tab.url = "https://third.test/items";
    await api.tabs.onUpdated.trigger(35, { url: tab.url }, tab);
  } else if (action === "stop") send({ type: "stop" });
  else
    vi.mocked(api.permissions.onRemoved.addListener).mock.calls[0]?.[0]({
      permissions: ["webRequest"],
    });
  await flush();
  held.resolve();
  await flush();
  if (action === "next") {
    expect(last()).toMatchObject({ type: "live", switching: false, origin: "https://third.test" });
    send({ type: "stop" });
  }
  expect(before).toHaveBeenCalledTimes(action === "next" ? 2 : 1);
  expect(last()).toMatchObject({
    type: "result",
    reason: action === "revoke" ? "revoked" : "stopped",
  });
  expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test.each([
  ["permission", "revoked"],
  ["loading", "interrupted"],
  ["restricted", "changed"],
])("fails closed on %s during navigation", async (cause, reason) => {
  const { send, last, before, state, tab } = setup();
  await flush();
  send({ ...start, reload: false });
  await flush();
  state.allowed = cause !== "permission";
  tab.url = cause === "restricted" ? "chrome://settings/" : "https://next.test/";
  tab.status = cause === "loading" ? "loading" : "complete";
  await api.tabs.onUpdated.trigger(35, { status: tab.status, url: tab.url }, tab);
  await vi.advanceTimersByTimeAsync(16_000);
  expect(last()).toMatchObject({ type: "result", reason });
  expect(before).toHaveBeenCalledOnce();
  expect(api.webRequest.onBeforeRequest.hasListeners()).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test.each(["limit", "timeout"])("navigation preserves the original %s", async (reason) => {
  const { send, last, before, tab, state } = setup();
  await flush();
  send({ ...start, reload: false });
  await flush();
  for (let n = 0; n < 499; n++) before.mock.calls[0]?.[0](request(String(n)));
  await vi.advanceTimersByTimeAsync(599_000);
  state.documentId = "second";
  await api.tabs.onUpdated.trigger(35, { status: "loading" }, tab);
  await api.tabs.onUpdated.trigger(35, { status: "complete" }, tab);
  await flush();
  expect(last()).toMatchObject({ type: "live", count: 499, switching: false });
  if (reason === "limit") before.mock.calls.at(-1)?.[0](request("last", "second"));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(last()).toMatchObject({ type: "result", reason });
  expect(vi.getTimerCount()).toBe(0);
});

test.each(["revocation", "all hosts", "close panel", "move", "timeout", "discard"])(
  "stops on %s; releases lock, timers and listeners",
  async (action) => {
    const save = vi.fn(async () => {});
    const { send, last, leave, before, headers, ping } = setup(undefined, save);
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
        origins: [`${origin}/*`],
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
    if (action === "timeout") await vi.advanceTimersByTimeAsync(565_000);
    if (action === "close panel") leave();
    if (action === "discard") send({ type: "discard" });
    expect(save).toHaveBeenCalledTimes(action === "timeout" ? 1 : 0);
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
        reason: action === "timeout" ? "timeout" : action === "move" ? "changed" : "revoked",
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
