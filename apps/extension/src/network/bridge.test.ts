import { afterEach, expect, test, vi } from "vitest";
import type { Browser } from "wxt/browser";
import { fakeBrowser as api } from "wxt/testing/fake-browser";
import { networkEvidence } from "../recording/share";
import { connectNetwork } from "./client";
import { listenNetwork } from "./devtools";
import { PANEL, SOURCE } from "./protocol";
import { consumeNetwork, serveNetwork } from "./serve";

type Sender = Browser.runtime.MessageSender;
function event<T extends unknown[]>() {
  const listeners = new Set<(...args: T) => void>();
  return {
    addListener: (fn: (...args: T) => void) => listeners.add(fn),
    removeListener: (fn: (...args: T) => void) => listeners.delete(fn),
    fire: (...args: T) => {
      for (const fn of listeners) fn(...args);
    },
    listeners,
  };
}

function pair(name: string, sender: Sender, wire: unknown[]) {
  let closed = false;
  const ends = [0, 1].map((i) => ({
    name,
    sender: i === 1 ? sender : undefined,
    onDisconnect: event<[]>(),
    onMessage: event<[unknown]>(),
    postMessage(data: unknown) {
      if (closed) throw Error("closed");
      wire.push(data);
      const copy = structuredClone(data);
      queueMicrotask(() => ends[1 - i]?.onMessage.fire(copy));
    },
    disconnect() {
      if (closed) return;
      closed = true;
      queueMicrotask(() => ends[1 - i]?.onDisconnect.fire());
    },
  }));
  return ends as unknown as [Browser.runtime.Port, Browser.runtime.Port];
}

const panelId = "panel-1";
const origin = "https://gallery.test";
const recipient = "model-1";
const panel = () => ({
  id: api.runtime.id,
  url: api.runtime.getURL("/sidepanel.html"),
  documentId: panelId,
});
// Chrome does not include a documentId for DevTools extension pages.
const dev = () => ({ id: api.runtime.id, url: api.runtime.getURL("/devtools.html") });
const flush = () => vi.advanceTimersByTimeAsync(500);
async function receive<T>(pending: Promise<T>) {
  const result = pending.catch((error: Error) => error.message);
  await flush();
  return result;
}

function setup(conversation: string | null = "chat") {
  vi.useFakeTimers();
  const state = { documentId: "first", allowed: true, fail: false, hold: false };
  const tab = {
    id: 35,
    active: true,
    windowId: 7,
    url: origin,
    status: "complete",
    incognito: false,
  } as Browser.tabs.Tab;
  vi.spyOn(api.windows, "get").mockImplementation(
    async () => ({ type: "normal", id: 7 }) as Browser.windows.Window,
  );
  vi.spyOn(api.tabs, "query").mockImplementation(async () => [{ ...tab }]);
  vi.spyOn(api.permissions, "contains").mockImplementation(async () => state.allowed);
  vi.spyOn(api.scripting, "executeScript").mockImplementation(async () => [
    { frameId: 0, documentId: state.documentId, result: "ready" },
  ]);
  const events = event<[unknown, Sender]>();
  const activated = event<[{ windowId: number; tabId: number }]>();
  const updated = event<[number, Browser.tabs.OnUpdatedInfo, Browser.tabs.Tab]>();
  const revoked = event<[Browser.permissions.Permissions]>();
  for (const [real, fake] of [
    [api.runtime.onMessage, events],
    [api.tabs.onActivated, activated],
    [api.permissions.onRemoved, revoked],
    [api.tabs.onUpdated, updated],
    [api.tabs.onDetached, event()],
    [api.tabs.onReplaced, event()],
    [api.tabs.onRemoved, event()],
  ] as const) {
    vi.spyOn(real, "addListener").mockImplementation(fake.addListener as never);
    vi.spyOn(real, "removeListener").mockImplementation(fake.removeListener as never);
  }
  const wire: unknown[] = [];
  const broadcasts: unknown[] = [];
  const panels: Browser.runtime.Port[] = [];
  const sources: Browser.runtime.Port[] = [];
  vi.spyOn(api.runtime, "connect").mockImplementation(((info: { name: string }) => {
    const [local, remote] = pair(info.name, info.name === PANEL ? panel() : dev(), wire);
    if (info.name === PANEL) panels.push(remote);
    else sources.push(local);
    serveNetwork(remote);
    return local;
  }) as typeof api.runtime.connect);
  vi.spyOn(api.runtime, "sendMessage").mockImplementation((async (data: { type: string }) => {
    broadcasts.push(data);
    const worker = { id: api.runtime.id, url: api.runtime.getURL("/background.js") };
    const from =
      data.type === "network-release" ? panel() : data.type === "network-expired" ? dev() : worker;
    events.fire(data, from);
  }) as typeof api.runtime.sendMessage);
  const raw = {
    entries: [
      {
        request: {
          method: "GET",
          url: "https://cdn.test/path?page=5",
          headers: [{ name: "Cookie", value: "PRIVATE_VALUE" }],
        },
        response: { status: 200 },
      },
    ],
  };
  let finish = () => {};
  const getHAR = vi.fn((callback: (log: unknown) => void) => {
    if (state.fail) throw Error("PRIVATE_VALUE");
    finish = () => callback(raw);
    if (!state.hold) finish();
  });
  const expired = vi.fn();
  const client = connectNetwork(7, conversation, expired);
  const source = (id = 35, read = getHAR) =>
    listenNetwork({ inspectedWindow: { tabId: id }, network: { getHAR: read } });
  const consume = (
    token: string,
    doc = panelId,
    chat = "chat",
    to = recipient,
    fresh = conversation === null,
  ) => consumeNetwork(token, doc, chat, to, 7, fresh);
  return {
    state,
    client,
    source,
    expired,
    wire,
    broadcasts,
    panels,
    sources,
    events,
    consume,
    activated,
    updated,
    revoked,
    tab,
    getHAR,
    finish: () => finish(),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  api.reset();
});

test("unrelated ports pass through; cross-role, missing document, suffix, foreign and unsolicited ports close", () => {
  const [other] = pair("chat", dev(), []);
  expect(serveNetwork(other)).toBe(false);
  for (const sender of [
    dev(),
    { ...panel(), id: "foreign" },
    { ...panel(), documentId: undefined },
    { ...panel(), url: `${panel().url}.other` },
  ]) {
    const [, port] = pair(PANEL, sender, []);
    const close = vi.spyOn(port, "disconnect");
    expect(serveNetwork(port)).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  }
  for (const sender of [panel(), dev()]) {
    const [, port] = pair(`${SOURCE}${crypto.randomUUID()}`, sender, []);
    const close = vi.spyOn(port, "disconnect");
    expect(serveNetwork(port)).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  }
});

test("inspect never reads; only the matching source reads, not on freeze or one-shot send after idle", async () => {
  const { client, getHAR, source, wire, broadcasts, consume, panels, expired } = setup(null);
  const other = vi.fn();
  const leaveOther = source(88, other);
  expect(await receive(client.inspect())).toBe("offline");
  const leave = source();
  expect(await receive(client.inspect())).toEqual({ origin });
  expect(getHAR).not.toHaveBeenCalled();
  const view = client.read();
  await flush();
  const snapshot = await view;
  expect(snapshot.rows[0]?.origin).toBe("https://cdn.test");
  const text = networkEvidence(snapshot.rows, [0], ["query"]);
  panels.at(-1)?.disconnect();
  await flush();
  expect(expired).not.toHaveBeenCalled();
  const freeze = client.freeze([0], ["query"], recipient, text);
  await flush();
  const token = await freeze;
  panels.at(-1)?.disconnect();
  await flush();
  const sends = Promise.all([consume(token), consume(token)]);
  await flush();
  expect(await sends).toEqual([text, undefined]);
  expect(await receive(consume(token))).toBeUndefined();
  expect(getHAR).toHaveBeenCalledOnce();
  expect(other).not.toHaveBeenCalled();
  expect(JSON.stringify(wire)).not.toContain("PRIVATE_VALUE");
  for (const item of broadcasts) expect(Object.keys(item as object).sort()).toEqual(["id", "type"]);
  expect(JSON.stringify(broadcasts)).not.toContain(token);
  client.close();
  leave();
  leaveOther();
  expect(vi.getTimerCount()).toBe(0);
});

test("ambiguous sources never get read commands", async () => {
  const { client, source, getHAR } = setup();
  const a = source(),
    b = source();
  expect(await receive(client.inspect())).toBe("unavailable");
  expect(getHAR).not.toHaveBeenCalled();
  client.close();
  a();
  b();
});

test("failed refresh preserves the previous snapshot; preview must match trusted rows", async () => {
  const { client, state, source } = setup();
  const leave = source();
  await receive(client.inspect());
  const read = client.read();
  await flush();
  const { rows } = await read;
  const preview = networkEvidence(rows, [0], []);
  state.fail = true;
  expect(await receive(client.read())).toBe("failed");
  expect(await receive(client.freeze([0], [], recipient, "invented"))).toBe("failed");
  expect(await receive(client.freeze([0], [], recipient, preview))).toMatch(/^[\da-f-]{36}$/);
  client.close();
  leave();
});

test.each(["panel", "chat", "recipient", "document", "permission", "close", "F12"])(
  "frozen evidence cannot survive a changed %s",
  async (change) => {
    const { client, source, state, consume, expired } = setup();
    const leave = source();
    await receive(client.inspect());
    const read = client.read();
    await flush();
    const preview = networkEvidence((await read).rows, [0], []);
    const freeze = client.freeze([0], [], recipient, preview);
    await flush();
    const token = await freeze;
    if (change === "document") state.documentId = "new";
    if (change === "permission") state.allowed = false;
    if (change === "close") client.close();
    if (change === "F12") {
      leave();
      expect(expired).toHaveBeenCalledOnce();
    }
    const reply = consume(
      token,
      change === "panel" ? "other" : panelId,
      change === "chat" ? "other" : "chat",
      change === "recipient" ? "other" : recipient,
    );
    expect(await receive(reply)).toBeUndefined();
    client.close();
    leave();
  },
);

test.each([null, "chat"])(
  "a grant from %s cannot cross the new/existing conversation boundary",
  async (conversation) => {
    const { client, source, consume } = setup(conversation);
    const leave = source();
    await receive(client.inspect());
    const read = client.read();
    await flush();
    const preview = networkEvidence((await read).rows, [0], []);
    const freeze = client.freeze([0], [], recipient, preview);
    await flush();
    const token = await freeze;
    expect(
      await receive(consume(token, panelId, "chat", recipient, conversation !== null)),
    ).toBeUndefined();
    expect(await receive(consume(token))).toBeUndefined();
    client.close();
    leave();
  },
);

test("removing a draft during the final permission check cancels the claimed grant", async () => {
  const { client, source, consume, wire } = setup();
  const leave = source();
  await receive(client.inspect());
  const read = client.read();
  await flush();
  const preview = networkEvidence((await read).rows, [0], []);
  const freeze = client.freeze([0], [], recipient, preview);
  await flush();
  const token = await freeze;
  const check = Promise.withResolvers<boolean>();
  vi.mocked(api.permissions.contains)
    .mockImplementationOnce(async () => true)
    .mockImplementationOnce(() => check.promise);
  const sending = consume(token);
  await flush();
  expect(wire).toContainEqual({ type: "evidence", text: preview });
  client.close();
  await flush();
  check.resolve(true);
  expect(await sending).toBeUndefined();
  leave();
});

test("twenty open/read/close cycles leave no grants, pending timers or listeners", async () => {
  const { client, source, expired, broadcasts, activated, events } = setup();
  const leave = source();
  for (let n = 0; n < 20; n++) {
    const inspector = n === 0 ? client : connectNetwork(7, "chat", expired);
    await receive(inspector.inspect());
    expect(await receive(inspector.read())).toHaveProperty("rows");
    inspector.close();
    await flush();
    expect(activated.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  }
  leave();
  expect(events.listeners.size).toBe(0);
  expect(JSON.stringify(broadcasts)).not.toContain("network-expired");
  expect(expired).not.toHaveBeenCalled();
});

test("unsupported APIs and missing site access do not look like a closed F12", async () => {
  const { client, state } = setup();
  const leave = listenNetwork({ inspectedWindow: { tabId: 35 } });
  expect(await receive(client.inspect())).toBe("unsupported");
  state.allowed = false;
  expect(await receive(client.inspect())).toBe("permission");
  client.close();
  leave();
});

test("reject an invalid request during discovery and disconnect late probe replies", async () => {
  const { client, events, sources, source, getHAR } = setup();
  const leave = source();
  const [local, remote] = pair(PANEL, panel(), []);
  const closed = vi.fn();
  local.onDisconnect.addListener(closed);
  serveNetwork(remote);
  local.postMessage({
    type: "inspect",
    session: crypto.randomUUID(),
    windowId: 7,
    conversationId: null,
  });
  await vi.advanceTimersByTimeAsync(10);
  local.postMessage({ type: "consume", token: crypto.randomUUID() });
  await flush();
  expect(closed).toHaveBeenCalledOnce();
  expect(sources).toHaveLength(1);
  const probe = { type: "network-probe", id: crypto.randomUUID() };
  events.fire(probe, panel());
  expect(sources).toHaveLength(1);
  events.fire(probe, { id: api.runtime.id, url: api.runtime.getURL("/background.js") });
  await flush();
  expect(getHAR).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  client.close();
  leave();
});

test("a lost DevTools port invalidates the snapshot even without a pagehide message", async () => {
  const { client, source, sources, expired } = setup();
  const leave = source();
  await receive(client.inspect());
  await receive(client.read());
  for (const port of sources) port.disconnect();
  await flush();
  expect(expired).toHaveBeenCalledOnce();
  await expect(client.read()).rejects.toThrow("changed");
  leave();
  expect(vi.getTimerCount()).toBe(0);
});

test("a different document during discovery never receives the confirmed read", async () => {
  const { client, source, state, getHAR } = setup();
  const leave = source();
  await receive(client.inspect());
  const read = client.read().catch((error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(25);
  state.documentId = "new";
  await flush();
  expect(await read).toBe("changed");
  expect(getHAR).not.toHaveBeenCalled();
  client.close();
  leave();
});

test("canceling while getHAR is pending rejects the read and releases all guards", async () => {
  const { client, source, state, finish, activated, updated, revoked, events, expired } = setup();
  const leave = source();
  await receive(client.inspect());
  state.hold = true;
  const read = client.read().catch((error: Error) => error.message);
  await flush();
  client.close();
  finish();
  await flush();
  expect(await read).toBe("changed");
  expect(expired).not.toHaveBeenCalled();
  leave();
  for (const guard of [activated, updated, revoked, events]) expect(guard.listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("history routes survive; losing the active tab, document or access expires exactly once", async () => {
  const { client, source, state, tab, expired, activated, updated, revoked } = setup();
  const leave = source();
  await receive(client.inspect());
  updated.fire(35, { url: `${origin}/next` }, tab);
  activated.fire({ windowId: 8, tabId: 36 });
  await flush();
  expect(expired).not.toHaveBeenCalled();
  state.documentId = "new";
  updated.fire(35, { status: "complete" }, tab);
  await flush();
  expect(expired).toHaveBeenCalledOnce();
  revoked.fire({ origins: ["<all_urls>"] });
  activated.fire({ windowId: 7, tabId: 36 });
  expect(expired).toHaveBeenCalledOnce();
  leave();
});

test("late HAR after timeout cannot win, no concurrent refresh", async () => {
  const { client, source, getHAR, state, finish } = setup();
  const leave = source();
  await receive(client.inspect());
  state.hold = true;
  const first = receive(client.read());
  await flush();
  await expect(client.read()).rejects.toThrow("failed");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await first).toBe("failed");
  finish();
  await flush();
  expect(getHAR).toHaveBeenCalledOnce();
  client.close();
  leave();
  expect(vi.getTimerCount()).toBe(0);
});

test("document changes between getHAR and publication discard results", async () => {
  const { client, source, state, finish } = setup();
  const leave = source();
  await receive(client.inspect());
  state.hold = true;
  const read = client.read().catch((error: Error) => error.message);
  await flush();
  state.documentId = "other";
  finish();
  await flush();
  expect(await read).toBe("changed");
  client.close();
  leave();
});
