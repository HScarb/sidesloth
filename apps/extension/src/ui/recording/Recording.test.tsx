import { flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import type { Browser } from "wxt/browser";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { Update } from "../../recording/protocol";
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
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key) => key);
  const view = panel({}, modelsRead([], { selected: null, effort: {} }));
  dispose = view.dispose;
  const { el, click } = view;
  const find = (selector: string) => el.querySelector<HTMLInputElement>(selector);
  expect(find("[data-no-model]")).not.toBeNull();
  expect(connect).not.toHaveBeenCalled();
  const open = async (reloadAllowed = true, needsGrant = false) => {
    const current = port();
    connect.mockReturnValueOnce(
      current as unknown as ReturnType<typeof fakeBrowser.runtime.connect>,
    );
    click("[data-record]");
    await vi.waitFor(() =>
      expect(current.postMessage).toHaveBeenCalledExactlyOnceWith({
        type: "inspect",
        windowId: win?.id,
      }),
    );
    current.emit(needsGrant ? { type: "grant", origin } : { type: "ready", origin, reloadAllowed });
    await vi.waitFor(() => expect(find("[data-record-start]")).not.toBeNull());
    return current;
  };
  return { ...view, find, request, open };
}

test("without a key, inspect first and request permission once in the final click; never start after denial", async () => {
  const { find, open, request, el } = await setup();
  request.mockResolvedValue(false);
  const current = await open(true, true);
  expect(find("[data-record-panel]")?.textContent).toContain(origin);
  expect(find("[data-reload]")).toBeNull();
  expect(request).not.toHaveBeenCalled();
  const start = find("[data-record-start]");
  start?.click();
  start?.click();
  expect(request).toHaveBeenCalledExactlyOnceWith({ permissions: ["webRequest"] });
  await vi.waitFor(() => expect(el.querySelector("[data-record-error=permission]")).not.toBeNull());
  expect(current.postMessage).toHaveBeenCalledOnce();
  expect(current.disconnect).toHaveBeenCalledOnce();
});

test("detailed requires explicit fallback, custom edits can be cancelled, video pages never reload", async () => {
  const { click, find, open, request, el } = await setup();
  const current = await open(false);
  expect(find("[data-reload]")?.checked).toBe(false);
  expect(find("[data-reload]")?.disabled).toBe(true);
  click("[data-preset=detailed]");
  click("[data-preset=custom]");
  expect(el.querySelectorAll("[data-field]:checked")).toHaveLength(6);
  click("[data-clear-fields]");
  click("[data-cancel-fields]");
  expect(find("[data-preset=detailed]")?.getAttribute("aria-pressed")).toBe("true");
  click("[data-record-start]");
  expect(request).not.toHaveBeenCalled();
  click("[data-schema-consent]");
  click("[data-record-start]");
  await vi.waitFor(() =>
    expect(current.postMessage).toHaveBeenLastCalledWith({
      type: "start",
      fields: [...fields, "requestHeaders", "responseHeaders"],
      reload: false,
    }),
  );
  current.emit({ type: "preparing" });
  current.emit({ type: "live", count: 2 });
  click("[data-record-discard]");
  expect(current.postMessage).toHaveBeenLastCalledWith({ type: "discard" });
  expect(current.disconnect).toHaveBeenCalledOnce();
  expect(find("[data-record-panel]")).toBeNull();
});

test("custom starts from current selection, rechecks schema consent and can record just basic facts", async () => {
  const { click, find, open, el } = await setup();
  const current = await open();
  click("[data-preset=custom]");
  expect(el.querySelectorAll("[data-field]:checked")).toHaveLength(3);
  click("[data-select-all]");
  click("[data-apply-fields]");
  expect(find("[data-record-start]")?.disabled).toBe(true);
  click("[data-schema-consent]");
  click("[data-preset=custom]");
  click("[data-field=body]");
  click("[data-apply-fields]");
  expect(find("[data-record-start]")?.disabled).toBe(true);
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
  expect(find("[data-schema-consent]")?.checked).toBe(false);
  pressEscape();
  expect(find("[data-record-panel]")).toBeNull();
  expect(document.activeElement).toBe(find("[data-record]"));
  expect(request).not.toHaveBeenCalled();
  expect(current.postMessage).toHaveBeenCalledOnce();
  expect(current.disconnect).toHaveBeenCalledOnce();
});

test("cancel pending permission, ignore old callbacks after reopening and disconnect on panel disposal", async () => {
  const { click, find, open, request } = await setup();
  let grant = () => {};
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      grant = () => resolve(true);
    }),
  );
  const old = await open(true, true);
  click("[data-record-start]");
  click("[data-record-cancel]");
  expect(old.disconnect).toHaveBeenCalledOnce();
  const next = await open();
  grant();
  await Promise.resolve();
  old.emit({ type: "error", reason: "changed" });
  old.drop();
  expect(old.postMessage).toHaveBeenCalledOnce();
  expect(find("[data-record-start]")).not.toBeNull();
  click("[data-record-start]");
  await vi.waitFor(() =>
    expect(next.postMessage).toHaveBeenLastCalledWith({ type: "start", fields, reload: true }),
  );
  next.emit({ type: "live", count: 0 });
  dispose?.();
  dispose = undefined;
  expect(next.disconnect).toHaveBeenCalledOnce();
  expect(next.onMessage.removeListener).toHaveBeenCalledOnce();
  expect(next.onDisconnect.removeListener).toHaveBeenCalledOnce();
});

test("switching chats keeps recording independent; stop once and export the same paged, redacted evidence", async () => {
  const { click, find, open, el, chat, type, input } = await setup();
  const current = await open();
  click("[data-record-start]");
  await vi.waitFor(() => expect(current.postMessage).toHaveBeenCalledTimes(2));
  current.emit({ type: "live", count: 0 });
  expect(document.activeElement === find("[data-record]")).toBe(true);
  click("[data-new-chat]");
  type("unrelated draft");
  current.emit({ type: "live", count: 50 });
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
    path: "/api/list",
    body: { page: index + 1 },
  }));
  current.emit({ type: "result", reason: "limit", rows });
  current.drop();
  await vi.waitFor(() => expect(find("[data-record-result=limit]")).not.toBeNull());
  expect(el.querySelectorAll("[data-endpoint]")).toHaveLength(1);
  expect(el.querySelectorAll("[data-request]").length).toBeLessThan(50);
  click('[data-request="1"]');
  expect(find("[data-changes]")?.textContent).toMatch(/page.*1.*2/);
  expect(find("[data-request-detail]")?.textContent).toContain("record_unknown");
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  click("[data-record-export]");
  const blob = create.mock.calls[0]?.[0] as Blob;
  expect(JSON.parse(await blob.text())).toEqual({ origin, fields, reason: "limit", rows });
  await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:test"));
  click("[data-record-close]");
  expect(input.value).toBe("unrelated draft");
  expect(chat.addFiles).not.toHaveBeenCalled();
  expect(chat.ask).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(find("[data-record]"));
});
