// @vitest-environment happy-dom
import { render } from "solid-js/web";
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
    const dispose = render(() => <SettingsView />, el);
    await vi.waitFor(() => expect(baseURL(el)).toBe("https://provider.test/v1"));
    dispose();
  }
  expect(added).toHaveBeenCalledTimes(5);
  expect(removed.mock.calls.map(([listener]) => listener)).toEqual(
    added.mock.calls.map(([listener]) => listener),
  );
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
  const dispose = render(() => <SettingsView />, el);
  const input = el.querySelector<HTMLInputElement>("input[name='baseURL']");
  dispose();
  release({ [SETTINGS_KEY]: stored });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(input?.value).toBe("");
  expect(removed).toHaveBeenCalledTimes(1);
});
