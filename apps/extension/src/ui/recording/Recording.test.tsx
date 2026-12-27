import type { ChatMessage } from "@sidesloth/core";
import { flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import type { Browser } from "wxt/browser";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { Update } from "../../recording/protocol";
import type { Row } from "../../recording/timeline";
import { modelsRead } from "../../testing/models";
import { panel } from "../../testing/panel";

vi.mock("../../chat/chat", () => ({ createChat: vi.fn() }));
vi.mock("../../platform/chat-store", () => ({ createChatStore: () => ({}) }));
vi.mock("../../platform/page-access", () => ({ createChromePageAccess: () => ({}) }));

const origin = "https://gallery.test";
const fields = ["query", "body", "metrics"];
let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

function port() {
  let message = (_update: Update) => {};
  let drop = () => {};
  return {
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: { addListener: (fn: typeof message) => (message = fn), removeListener: vi.fn() },
    onDisconnect: { addListener: (fn: typeof drop) => (drop = fn), removeListener: vi.fn() },
    emit(update: Update) {
      message(update);
      flush();
    },
    drop() {
      drop();
      flush();
    },
  };
}

async function setup() {
  const win = await fakeBrowser.windows.create({ focused: true });
  const permissions: { request(access: Browser.permissions.Permissions): Promise<boolean> } =
    fakeBrowser.permissions;
  const request = vi.spyOn(permissions, "request").mockResolvedValue(true);
  const connect = vi.spyOn(fakeBrowser.runtime, "connect");
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key, values) =>
    [key, ...(values ?? [])].join(" "),
  );
  const view = panel({}, modelsRead([], { selected: null, effort: {} }));
  Object.assign(view.chat, { recordingRecipient: () => null });
  dispose = view.dispose;
  const { el, click } = view;
  const find = (selector: string) => el.querySelector<HTMLInputElement>(selector);
  expect(find("[data-no-model]")).not.toBeNull();
  expect(connect).not.toHaveBeenCalled();
  const open = async (reloadAllowed = true, selector = "[data-record]") => {
    const current = port();
    connect.mockReturnValueOnce(
      current as unknown as ReturnType<typeof fakeBrowser.runtime.connect>,
    );
    click(selector);
    if (selector === "[data-record]") click("[data-record-new]");
    await vi.waitFor(() =>
      expect(current.postMessage).toHaveBeenCalledExactlyOnceWith({
        type: "inspect",
        windowId: win?.id,
        ...(view.chat.state.conversationId && { conversationId: view.chat.state.conversationId }),
      }),
    );
    current.emit({
      type: "ready",
      origin,
      reloadAllowed,
      token: "offer",
      tabId: 3,
      documentId: "doc",
    });
    await vi.waitFor(() => expect(find("[data-record-start]")).not.toBeNull());
    return current;
  };
  return { ...view, find, request, open };
}

test("the API menu moves focus without inspecting or recording; Escape returns to its button", async () => {
  const { click, find } = await setup();
  click("[data-record]");
  expect(document.activeElement).toBe(find("[data-record-new]"));
  const press = (key: string) => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    flush();
  };
  press("ArrowDown");
  expect(document.activeElement).toBe(find("[data-network-open]"));
  press("Escape");
  expect(find("[data-network-open]")).toBeNull();
  expect(document.activeElement).toBe(find("[data-record]"));
  expect(fakeBrowser.runtime.connect).not.toHaveBeenCalled();
});

const running = {
  id: "chat",
  answerId: "reply",
  runId: "run",
  origin,
  tabId: 3,
  fields: ["body" as const],
  paused: true,
};
const recipient = "PRIVATE_BINDING";
async function agent() {
  const view = await setup();
  view.updateModels(modelsRead());
  view.set((s) => {
    s.mode = "agent";
    s.conversationId = "chat";
    s.target = { tabId: 3, url: `${origin}/catalog`, title: "Gallery" };
  });
  Object.assign(view.chat, { recordingRecipient: () => ({ label: "Example / test", recipient }) });
  flush();
  return view;
}

test("an Agent recording must not silently replace a temporary Network batch", async () => {
  const { set, chat, open, click, find } = await agent();
  const configureRecording = vi.fn(() => true);
  Object.assign(chat, { configureRecording });
  set((s) => {
    s.recording = { network: true, indices: [1], label: "Example / test", preview: "R2 {}" };
  });
  flush();
  await open();
  click("[data-record-agent]");
  expect(find("[data-record-start]")?.disabled).toBe(true);
  expect(configureRecording).not.toHaveBeenCalled();
  click("[data-record-replace]");
  click("[data-record-start]");
  expect(configureRecording).toHaveBeenCalledOnce();
});

test("preconfiguration retains its offer but does not refresh, start or send", async () => {
  const { el, click, open, chat, find } = await agent();
  const configureRecording = vi.fn(() => true);
  Object.assign(chat, { configureRecording });
  const current = await open();
  click("[data-record-agent]");
  expect(find("[data-record-recipient]")?.textContent).toContain("Example / test");
  expect(el.textContent).not.toContain(recipient);
  click("[data-record-start]");
  expect(configureRecording).toHaveBeenCalledExactlyOnceWith(
    { fields, reload: true, recipient, token: "offer" },
    3,
    origin,
    expect.any(Function),
  );
  expect(find("[data-record-panel]")).toBeNull();
  expect(current.postMessage).toHaveBeenCalledOnce();
  expect(current.disconnect).not.toHaveBeenCalled();
  expect(chat.ask).not.toHaveBeenCalled();
});

test("approval upgrade keeps earlier fields, needs an addition and cannot refresh", async () => {
  const { set, click, find, open, chat } = await agent();
  const request = {
    id: "reply",
    role: "assistant",
    metadata: {
      mode: "agent",
      runId: "run",
      createdAt: 1,
      updatedAt: 2,
      calls: [],
      model: "test",
      turn: { status: "waiting" },
    },
    parts: [
      {
        type: "tool-request_recording",
        toolCallId: "call",
        input: {},
        state: "approval-requested",
        approval: { id: "approval" },
      },
      {
        type: "data-approval",
        data: {
          reason: "recording",
          toolCallId: "call",
          url: "https://previous.test",
          title: "Gallery",
          tabId: 3,
          upgrade: true,
        },
      },
    ],
  } as ChatMessage;
  set((s) => {
    s.messages = [request];
    s.recordings = [running];
  });
  flush();
  const current = await open(true, "[data-allow=recording]");
  expect(find("[data-reload]")).toBeNull();
  expect(find("[data-record-start]")?.disabled).toBe(true);
  click("[data-preset=custom]");
  click("[data-clear-fields]");
  expect(find("[data-field=body]")?.checked).toBe(true);
  expect(find("[data-field=body]")?.disabled).toBe(true);
  click("[data-field=requestHeaders]");
  click("[data-apply-fields]");
  click("[data-record-start]");
  expect(chat.decide).toHaveBeenCalledExactlyOnceWith("reply", "approval", true, false, {
    fields: ["body", "requestHeaders"],
    reload: false,
    recipient,
    token: "offer",
  });
  expect(current.postMessage).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(current.disconnect).toHaveBeenCalledOnce());
});

test("a paused recording can be taken over only after Agent stops; manual start is a separate click", async () => {
  const { set, find, open, chat } = await agent();
  const stop = Promise.withResolvers<boolean>();
  const stopRecording = vi.fn(() => stop.promise);
  Object.assign(chat, { stopRecording });
  set((s) => {
    s.recordings = [running];
  });
  flush();
  expect(find("[data-record-agent-live]")?.textContent).toContain("record_paused");
  const pending = open(true, "[data-record-takeover]");
  expect(stopRecording).toHaveBeenCalledWith(running);
  expect(fakeBrowser.runtime.connect).not.toHaveBeenCalled();
  stop.resolve(true);
  const current = await pending;
  expect(find("[data-reload]")?.checked).toBe(false);
  expect(find("[data-record-agent]")).toBeNull();
  expect(current.postMessage).toHaveBeenCalledOnce();
  expect(chat.ask).not.toHaveBeenCalled();
});

test("switching away and back cannot attach a late manual result to another draft", async () => {
  const { chat, open, click, find } = await agent();
  const attachRecording = vi.fn();
  const original = new AbortController();
  Object.assign(chat, { attachRecording, draftSignal: original.signal });
  const current = await open();
  click("[data-record-start]");
  current.emit({ type: "live", origin, switching: false, count: 1 });
  original.abort();
  current.emit({
    type: "result",
    reason: "stopped",
    savedId: "saved",
    rows: [{ at: 1, method: "GET", phase: "operation", status: 200, path: "/api/list" }],
  });
  await vi.waitFor(() => expect(find("[data-request]")).not.toBeNull());
  expect(find("[data-share-request]")).toBeNull();
  expect(attachRecording).not.toHaveBeenCalled();
});

test("a local reference cannot go out on Enter or on a suggestion, and send shows its recipient", async () => {
  const { set, chat, el, click, type, input, find } = await agent();
  set((s) => {
    s.recording = { id: "saved" };
    s.includePage = false;
  });
  flush();
  type("Review");
  expect(find("[data-send]")?.disabled).toBe(true);
  expect(find("[data-suggestion]")).toBeNull();
  set((s) => {
    s.recording = { id: "saved", indices: [3], label: "Example / test" };
  });
  flush();
  expect(el.querySelector("[data-record-draft]")?.textContent).toMatch(/R4.*Example/);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(chat.ask).not.toHaveBeenCalled();
  click("[data-send]");
  expect(chat.ask).toHaveBeenCalledWith("Review", "agent");
});

test("saved manual results add only a removable local reference to the original draft", async () => {
  const { click, open, chat } = await setup();
  const attachRecording = vi.fn();
  Object.assign(chat, { attachRecording });
  const current = await open();
  click("[data-record-start]");
  current.emit({ type: "live", origin, switching: false, count: 1 });
  click("[data-record]");
  current.emit({ type: "result", reason: "stopped", savedId: "saved", rows: [] });
  expect(attachRecording).toHaveBeenCalledExactlyOnceWith("saved");
  expect(chat.ask).not.toHaveBeenCalled();
});

test("when local storage fails the result stays exportable and does not claim to be saved", async () => {
  const { click, open, find } = await setup();
  const current = await open();
  click("[data-record-start]");
  current.emit({ type: "result", reason: "limit", saveFailed: true, rows: [] });
  await vi.waitFor(() => expect(find("[data-record-result=limit]")).not.toBeNull());
  expect(find("[data-record-panel]")?.textContent).toContain("record_save_failed");
});

test("without a key, opening just inspects and a double click starts once without a permission prompt", async () => {
  const { find, open, request } = await setup();
  const current = await open();
  expect(find("[data-record-panel]")?.textContent).toContain(origin);
  expect(find("[data-reload]")?.checked).toBe(true);
  expect(current.postMessage).toHaveBeenCalledOnce();
  const start = find("[data-record-start]");
  start?.click();
  start?.click();
  expect(request).not.toHaveBeenCalled();
  expect(current.postMessage).toHaveBeenCalledTimes(2);
  expect(current.postMessage).toHaveBeenLastCalledWith({ type: "start", fields, reload: true });
});

test("detailed starts directly, custom edits can be cancelled, video pages never reload", async () => {
  const { click, find, open, request, el } = await setup();
  const current = await open(false);
  expect(find("[data-reload]")?.checked).toBe(false);
  expect(find("[data-reload]")?.disabled).toBe(true);
  click("[data-preset=detailed]");
  click("[data-preset=custom]");
  expect(el.querySelectorAll("[data-field]:checked")).toHaveLength(5);
  expect(find("[data-field=schema]")).toBeNull();
  click("[data-clear-fields]");
  click("[data-cancel-fields]");
  expect(find("[data-preset=detailed]")?.getAttribute("aria-pressed")).toBe("true");
  expect(find("[data-record-start]")?.disabled).toBe(false);
  expect(request).not.toHaveBeenCalled();
  click("[data-record-start]");
  await vi.waitFor(() =>
    expect(current.postMessage).toHaveBeenLastCalledWith({
      type: "start",
      fields: [...fields, "requestHeaders", "responseHeaders"],
      reload: false,
    }),
  );
  current.emit({ type: "preparing" });
  current.emit({ type: "live", origin, switching: false, count: 2 });
  click("[data-record-discard]");
  expect(current.postMessage).toHaveBeenLastCalledWith({ type: "discard" });
  expect(current.disconnect).toHaveBeenCalledOnce();
  expect(find("[data-record-panel]")).toBeNull();
});

test("select all starts with the five available fields and no downgrade prompt", async () => {
  const { click, find, open, el } = await setup();
  const current = await open();
  click("[data-preset=custom]");
  expect(el.querySelectorAll("[data-field]:checked")).toHaveLength(3);
  click("[data-select-all]");
  expect(el.querySelectorAll("[data-field]:checked")).toHaveLength(5);
  click("[data-apply-fields]");
  expect(find("[data-schema-consent]")).toBeNull();
  expect(find("[data-record-start]")?.disabled).toBe(false);
  click("[data-record-start]");
  expect(current.postMessage).toHaveBeenLastCalledWith({
    type: "start",
    fields: [...fields, "requestHeaders", "responseHeaders"],
    reload: true,
  });
});

test("clearing custom fields records just basic facts", async () => {
  const { click, find, open, el } = await setup();
  const current = await open();
  click("[data-preset=custom]");
  click("[data-clear-fields]");
  click("[data-apply-fields]");
  expect(el.textContent).toContain("record_basic_only");
  click("[data-reload]");
  click("[data-record-start]");
  await vi.waitFor(() =>
    expect(current.postMessage).toHaveBeenLastCalledWith({
      type: "start",
      fields: [],
      reload: false,
    }),
  );
  current.drop();
  expect(find("[data-record-error=interrupted]")).not.toBeNull();
});

test("Escape cancels a custom edit, then cancels the detailed offer without prompting", async () => {
  const { click, find, open, request } = await setup();
  const current = await open();
  const pressEscape = () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    flush();
  };
  click("[data-preset=detailed]");
  click("[data-preset=custom]");
  click("[data-clear-fields]");
  pressEscape();
  expect(find("[data-preset=detailed]")?.getAttribute("aria-pressed")).toBe("true");
  pressEscape();
  expect(find("[data-record-panel]")).toBeNull();
  expect(document.activeElement).toBe(find("[data-record]"));
  expect(request).not.toHaveBeenCalled();
  expect(current.postMessage).toHaveBeenCalledOnce();
  expect(current.disconnect).toHaveBeenCalledOnce();
});

test("ignore cancelled offers after reopening and disconnect on panel disposal", async () => {
  const { click, find, open } = await setup();
  const old = await open();
  click("[data-record-cancel]");
  expect(old.disconnect).toHaveBeenCalledOnce();
  const next = await open();
  old.emit({ type: "error", reason: "changed" });
  old.drop();
  expect(old.postMessage).toHaveBeenCalledOnce();
  expect(find("[data-record-start]")).not.toBeNull();
  click("[data-record-start]");
  await vi.waitFor(() =>
    expect(next.postMessage).toHaveBeenLastCalledWith({ type: "start", fields, reload: true }),
  );
  next.emit({ type: "live", origin, switching: false, count: 0 });
  dispose?.();
  dispose = undefined;
  expect(next.disconnect).toHaveBeenCalledOnce();
  expect(next.onMessage.removeListener).toHaveBeenCalledOnce();
  expect(next.onDisconnect.removeListener).toHaveBeenCalledOnce();
});

test("distinguishes empty, missing and unavailable fields and scrolls through long values without paging", async () => {
  const { click, find, open } = await setup();
  const current = await open();
  click("[data-preset=detailed]");
  click("[data-record-start]");
  const request = {
    format: 2,
    phase: "operation",
    at: 0,
    method: "POST",
    path: "/items/%2F",
    status: 200,
    query: "",
  } as const;
  const body = `${"<img src=x>\n".padEnd(4095, "a")}\u{20000}${"a".repeat(8000)}END_OF_BODY`;
  current.emit({
    type: "result",
    reason: "stopped",
    rows: [
      {
        ...request,
        body,
        requestHeaders: [
          ["X-Test", "first"],
          ["X-Test", "second"],
          ...Array.from({ length: 6 }, (_, i): [string, string] => ["X-Test", String(i)]),
          ["X-Test", "last value"],
        ],
        responseHeaders: [["Binary", [0, 255]]],
      },
      { ...request, body: "" },
      { ...request, body: { unavailable: "file" } },
      { ...request, body: { unavailable: "unreadable" } },
      { ...request, body: { unavailable: "limit" } },
    ] satisfies Extract<Row, { format: 2 }>[],
  });
  await vi.waitFor(() => expect(find("[data-request]")).not.toBeNull());
  expect(find("[data-request-detail]")).toBeNull();
  click('[data-request="0"]');
  const detail = () => find("[data-request-detail]")?.textContent;
  expect(document.activeElement).toBe(find("[data-detail-close]"));
  expect(find("[data-detail-prev]")?.disabled).toBe(true);
  expect(detail()).toContain(`${origin}/items/%2F`);
  expect(detail()).toContain("record_unknown");
  expect(detail()).not.toContain("<img");
  click("[data-record-tab=headers]");
  expect(detail()).toMatch(/X-Test.*first.*X-Test.*second/s);
  expect(detail()).toMatch(/Binary.*0.*255/s);
  expect(find("[data-field-value=requestHeaders] button")).toBeNull();
  expect(detail()).toContain("last value");
  click("[data-record-tab=payload]");
  expect(detail()).toContain("record_field_empty");
  expect(detail()).toContain("<img src=x>\n");
  expect(find("[data-request-detail] img")).toBeNull();
  const text = () => find('[data-field-value="body"] code')?.textContent ?? "";
  expect(text()).toBe(body);
  expect(find('[data-field-value="body"] button')).toBeNull();
  for (const key of ["field_empty", "file", "unreadable", "limit"]) {
    click("[data-detail-next]");
    expect(text()).toBe(`record_${key}`);
  }
  expect(find("[data-detail-next]")?.disabled).toBe(true);
  click('[data-request="0"]');
  expect(text().startsWith("<img src=x>")).toBe(true);
  click("[data-record-tab=raw]");
  const folded = find(".rec-json-folded");
  expect(folded?.getAttribute("aria-expanded")).toBe("false");
  click(".rec-json-folded");
  expect(folded?.getAttribute("aria-expanded")).toBe("true");
  expect(folded?.textContent).toContain("END_OF_BODY");
  expect(detail()).not.toContain("record_next");
  expect(find(".rec-json-key")?.textContent).toMatch(/^".+"$/);
  expect(find(".rec-json-string")?.textContent).toBeTruthy();
  expect(find(".rec-detail-top .rec-method")?.textContent).toBe("POST");
  expect(find("[data-request-detail] img")).toBeNull();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  click("[data-detail-copy]");
  const line = copy.mock.calls[0]?.[0] ?? "";
  expect(line).toMatch(/^R1 /);
  expect(JSON.parse(line.slice(3))).toMatchObject({ origin, body, query: "" });
  expect(line).not.toContain("<img");
  click("[data-detail-close]");
  expect(find("[data-request-detail]")).toBeNull();
});

test("JSON branches preserve duplicate keys, numeric spelling and text safety, and reset on navigation", async () => {
  const { click, find, open } = await setup();
  const current = await open();
  click("[data-record-start]");
  const request = {
    format: 2,
    phase: "operation",
    at: 0,
    method: "POST",
    path: "/data",
    status: 200,
  } as const;
  const body =
    '{"items":[{"id":9007199254740993,"id":1.00e+3,"escaped\\"key":"<img>,}]"}],"items":null}';
  current.emit({
    type: "result",
    reason: "stopped",
    rows: [
      { ...request, body },
      { ...request, body: '{"broken": [1,' },
      { ...request, body: "[true,false,{}]" },
    ],
  });
  await vi.waitFor(() => expect(find("[data-request]")).not.toBeNull());
  click('[data-request="0"]');
  click('[data-record-tab="payload"]');
  const tree = '[data-field-value="body"] .rec-json';
  const text = () => find(tree)?.textContent;
  expect(text()?.match(/"items"/g)).toHaveLength(2);
  expect(text()).not.toContain("9007199254740993");
  click(`${tree} button[aria-expanded="false"]`);
  click(`${tree} button[aria-expanded="false"]`);
  expect(text()).toContain("9007199254740993");
  expect(text()).toContain("1.00e+3");
  expect(text()).toContain("<img>,}]");
  expect(find(`${tree} img`)).toBeNull();
  click(`${tree} button`);
  expect(text()).not.toContain("9007199254740993");
  click("[data-detail-next]");
  expect(find(tree)).toBeNull();
  expect(find('[data-field-value="body"] code')?.textContent).toBe('{"broken": [1,');
  click("[data-detail-next]");
  expect(text()).toMatch(/true.*false.*\{\}/s);
});

test("detail navigation keeps original row numbers, tabs and checks but not stale clipboard results", async () => {
  const { click, find, chat, open } = await agent();
  Object.assign(chat, { attachRecording: vi.fn() });
  const current = await open();
  click("[data-record-start]");
  const first = {
    at: 0,
    phase: "operation",
    method: "POST",
    path: "/:redacted",
    status: 200,
  } as const;
  const other = "https://second.test";
  current.emit({
    type: "result",
    reason: "stopped",
    savedId: "saved",
    rows: [
      { ...first, body: { page: 1 } },
      { ...first, method: "GET", path: "/skip" },
      {
        ...first,
        format: 2,
        origin: other,
        path: "/submit",
        step: 3,
        segment: 2,
        metrics: { durationMs: 2.5, declaredBytes: 0 },
        body: [
          ["tag", "first"],
          ["tag", "second"],
        ],
      },
    ],
  });
  await vi.waitFor(() => expect(find("[data-request]")).not.toBeNull());
  click('[data-record-method="POST"]');
  const key = (selector: string, key: string) => {
    find(selector)?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    flush();
  };
  const detail = () => find("[data-request-detail]")?.textContent;
  click('[data-request="0"]');
  click("[data-detail-expand]");
  expect(find("[data-detail-expand]")?.title).toBe("record_detail_restore");
  key("[data-record-tab=general]", "ArrowRight");
  expect(document.activeElement).toBe(find("[data-record-tab=payload]"));
  expect(detail()).toMatch(/page.*1/);
  const pending = Promise.withResolvers<void>();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockReturnValueOnce(pending.promise);
  click("[data-detail-copy]");
  key("[data-detail-copy]", "ArrowDown");
  expect(detail()).toMatch(/R3.*tag.*first.*tag.*second/s);
  pending.resolve();
  await pending.promise;
  flush();
  expect(detail()).not.toContain("copied");
  click("[data-detail-check]");
  expect(find('[data-share-request="2"]')?.checked).toBe(true);
  click("[data-record-tab=general]");
  expect(detail()).toContain(`${other}/submit`);
  expect(detail()).toMatch(/2\.5 ms.*0 B.*segment 2.*step 3/s);
  copy.mockRejectedValueOnce(Error("Denied"));
  click("[data-detail-copy]");
  await vi.waitFor(() => expect(detail()).toContain("copy_failed"));
  expect(copy.mock.calls[1]?.[0]).toMatch(/^R3 .*second.test/);
  key("[data-detail-close]", "ArrowUp");
  expect(detail()).toContain("R1");
  expect(find("[data-detail-check]")?.checked).toBe(false);
  key("[data-detail-close]", "Escape");
  expect(find("[data-request-detail]")).toBeNull();
  expect(document.activeElement).toBe(find('[data-request="0"]'));
});

test("switching chats keeps recording independent; stop once and export the same paged raw evidence", async () => {
  const { click, find, open, el, chat, type, input } = await setup();
  const current = await open();
  click("[data-record-start]");
  await vi.waitFor(() => expect(current.postMessage).toHaveBeenCalledTimes(2));
  current.emit({ type: "live", origin, switching: false, count: 0 });
  expect(document.activeElement === find("[data-record]")).toBe(true);
  click("[data-new-chat]");
  type("unrelated draft");
  current.emit({ type: "live", origin, switching: true, count: 50 });
  expect(find("[data-record-switching]")?.textContent).toContain("record_switching");
  expect(find("[data-record-live]")?.textContent).not.toContain(origin);
  current.emit({ type: "live", origin: "https://other.test", switching: false, count: 50 });
  expect(find("[data-record-live]")?.textContent).toContain("https://other.test");
  expect(document.activeElement).toBe(input);
  expect(find("[data-record-live]")?.textContent).toContain("50");
  expect(current.disconnect).not.toHaveBeenCalled();
  click("[data-record]");
  click("[data-record]");
  expect(current.postMessage).toHaveBeenCalledTimes(3);
  expect(current.postMessage).toHaveBeenLastCalledWith({ type: "stop" });
  const rows = Array.from({ length: 50 }, (_, index) => ({
    at: index,
    phase: "operation" as const,
    status: 200,
    method: "POST",
    format: 2 as const,
    path: "/api/%2F/list",
    query: "?tag=one&tag=%2B&empty=",
    body: `{ "filter": { "page": ${index + 1} }, "note": "演示" }`,
  }));
  current.emit({ type: "result", reason: "limit", rows });
  current.drop();
  await vi.waitFor(() => expect(find("[data-record-result=limit]")).not.toBeNull());
  expect(el.querySelectorAll("[data-endpoint]")).toHaveLength(0);
  expect(el.querySelectorAll("[data-request]")).toHaveLength(20);
  expect(find("[data-request-detail]")).toBeNull();
  click('[data-request="1"]');
  expect(find("[data-changes]")?.textContent).toMatch(/page.*1.*2/);
  const detail = () => find("[data-request-detail]")?.textContent;
  expect(detail()).toContain("record_unknown");
  expect(detail()).toContain(`${origin}/api/%2F/list${rows[1]?.query}`);
  click("[data-record-tab=payload]");
  expect(detail()).toMatch(/tag.*one.*tag.*\+.*empty/s);
  expect(detail()).toContain('"filter"');
  const branch = '[data-field-value="body"] button[aria-expanded="false"]';
  click(branch);
  expect(detail()).toMatch(/"page": 2/);
  expect(detail()).toContain('"演示"');
  expect(detail()).not.toContain("record_requestHeaders");
  click("[data-record-tab=headers]");
  expect(detail()).toContain("record_not_recorded");
  click("[data-detail-close]");
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  click("[data-record-export]");
  expect(create).not.toHaveBeenCalled();
  expect(el.textContent).toContain("record_export_warning");
  click("[data-confirm-export]");
  const blob = create.mock.calls[0]?.[0] as Blob;
  expect(JSON.parse(await blob.text())).toEqual({ origin, fields, reason: "limit", rows });
  await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:test"));
  click("[data-record-close]");
  expect(input.value).toBe("unrelated draft");
  expect(chat.addFiles).not.toHaveBeenCalled();
  expect(chat.ask).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(find("[data-record]"));
});
