import { render } from "@solidjs/web";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { SETTINGS_KEY } from "../platform/settings";
import SettingsView from "./SettingsView";

const stored = {
  version: 1,
  provider: {
    kind: "openai-compatible",
    baseURL: "https://provider.test/v1",
    apiKey: "k",
    mainModel: "m",
    cheapModel: null,
  },
};

const baseURL = (el: HTMLElement) =>
  el.querySelector<HTMLInputElement>("input[name='baseURL']")?.value;

beforeEach(() => {
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key) => key);
});

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

test("opening and closing settings five times leaves no settings subscription behind", async () => {
  await fakeBrowser.storage.local.set({ [SETTINGS_KEY]: stored });
  vi.spyOn(fakeBrowser.permissions, "contains").mockResolvedValue(true as never);
  const added = vi.spyOn(fakeBrowser.storage.onChanged, "addListener");
  const removed = vi.spyOn(fakeBrowser.storage.onChanged, "removeListener");
  for (let i = 0; i < 5; i++) {
    const el = document.createElement("div");
    const dispose = render(() => <SettingsView onClearChats={() => Promise.resolve()} />, el);
    await vi.waitFor(() => expect(baseURL(el)).toBe("https://provider.test/v1"));
    dispose();
  }
  expect(added).toHaveBeenCalledTimes(5);
  expect(removed.mock.calls.map(([listener]) => listener)).toEqual(
    added.mock.calls.map(([listener]) => listener),
  );
});

test("clearing conversations only reports success after the worker confirms it", async () => {
  const clear = vi.fn(async () => {}).mockRejectedValueOnce(new Error("Clear failed"));
  const el = document.createElement("div");
  const dispose = render(() => <SettingsView onClearChats={clear} />, el);
  try {
    const button = Array.from(el.querySelectorAll("button")).find(
      (b) => b.textContent === "settings_clear_chats",
    );
    const notice = () => el.querySelector("[data-notice]")?.getAttribute("data-notice");
    button?.click();
    await vi.waitFor(() => expect(notice()).toBe("error_history"));
    button?.click();
    await vi.waitFor(() => expect(notice()).toBe("settings_chats_cleared"));
  } finally {
    dispose();
  }
});

test("testing a saved model records support separately and reports a text-only model", async () => {
  await fakeBrowser.storage.local.set({ [SETTINGS_KEY]: stored });
  vi.spyOn(fakeBrowser.permissions, "contains").mockResolvedValue(true as never);
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(
        'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      ),
    );
  const el = document.createElement("div");
  const dispose = render(() => <SettingsView onClearChats={() => Promise.resolve()} />, el);
  try {
    await vi.waitFor(() => expect(baseURL(el)).toBe(stored.provider.baseURL));
    el.querySelector<HTMLButtonElement>("form button[type='button']")?.click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-notice]")?.getAttribute("data-notice")).toBe(
        "settings_test_no_tools",
      ),
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(await fakeBrowser.storage.local.get("capabilities")).toEqual({
      capabilities: expect.objectContaining({
        "https://provider.test/m": { toolCalls: false, testedAt: expect.any(Number) },
      }),
    });
  } finally {
    dispose();
  }
});

test("a saved model change aborts the old test and ignores a late response", async () => {
  await fakeBrowser.storage.local.set({ [SETTINGS_KEY]: stored });
  vi.spyOn(fakeBrowser.permissions, "contains").mockResolvedValue(true as never);
  let respond: (response: Response) => void = () => undefined;
  const delayed = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  const send = vi.spyOn(globalThis, "fetch").mockReturnValue(delayed);
  const el = document.createElement("div");
  const dispose = render(() => <SettingsView onClearChats={() => Promise.resolve()} />, el);
  try {
    await vi.waitFor(() => expect(baseURL(el)).toBe(stored.provider.baseURL));
    el.querySelector<HTMLButtonElement>("form button[type='button']")?.click();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await fakeBrowser.storage.local.set({
      [SETTINGS_KEY]: { ...stored, provider: { ...stored.provider, mainModel: "new" } },
    });
    respond(
      new Response(
        'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(send.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(el.querySelector("[data-notice]")).toBeNull();
    expect(await fakeBrowser.storage.local.get("capabilities")).toEqual({});
  } finally {
    dispose();
  }
});

test("settings closed before they finish loading are not written afterwards", async () => {
  let release: (value: Record<string, unknown>) => void = () => undefined;
  vi.spyOn(fakeBrowser.storage.local, "get").mockReturnValue(
    new Promise((resolve) => {
      release = resolve;
    }) as never,
  );
  vi.spyOn(fakeBrowser.permissions, "contains").mockResolvedValue(true as never);
  const removed = vi.spyOn(fakeBrowser.storage.onChanged, "removeListener");
  const el = document.createElement("div");
  const dispose = render(() => <SettingsView onClearChats={() => Promise.resolve()} />, el);
  const input = el.querySelector<HTMLInputElement>("input[name='baseURL']");
  dispose();
  release({ [SETTINGS_KEY]: stored });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(input?.value).toBe("");
  expect(removed).toHaveBeenCalledTimes(1);
});

test("a saved key is not reused for a new origin when re-reading the settings fails", async () => {
  await fakeBrowser.storage.local.set({ [SETTINGS_KEY]: stored });
  vi.spyOn(fakeBrowser.permissions, "contains").mockResolvedValue(true as never);
  vi.spyOn(fakeBrowser.permissions, "request").mockResolvedValue(true as never);
  const el = document.createElement("div");
  const dispose = render(() => <SettingsView onClearChats={() => Promise.resolve()} />, el);
  await vi.waitFor(() => expect(baseURL(el)).toBe("https://provider.test/v1"));
  const field = el.querySelector<HTMLInputElement>("input[name='baseURL']") as HTMLInputElement;
  field.value = "https://other.test/v1";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  // A store write is readable from the next microtask, as between two real user events.
  await Promise.resolve();
  vi.spyOn(fakeBrowser.storage.local, "get").mockRejectedValueOnce(new Error("read failed"));
  el.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(el.querySelector("[data-notice]")).not.toBeNull());
  const after = await fakeBrowser.storage.local.get(SETTINGS_KEY);
  expect(after[SETTINGS_KEY]).toMatchObject({
    provider: { baseURL: "https://other.test/v1", apiKey: "" },
  });
  expect(el.querySelector("[data-notice]")?.getAttribute("data-notice")).toBe(
    "settings_key_cleared",
  );
  dispose();
});
