import { afterEach, expect, test, vi } from "vitest";
import type { Browser } from "wxt/browser";
import { fakeBrowser as api } from "wxt/testing/fake-browser";
import { target } from "../recording/target";

const origin = "https://gallery.test";
const signal = new AbortController().signal;

function setup() {
  const tab = {
    id: 35,
    active: true,
    windowId: 7,
    url: origin,
    status: "complete",
    incognito: false,
  } as Browser.tabs.Tab;
  const state = { documentId: "first" };
  vi.spyOn(api.windows, "get").mockImplementation(
    async () => ({ type: "normal", id: 7 }) as Browser.windows.Window,
  );
  vi.spyOn(api.tabs, "query").mockImplementation(async () => [{ ...tab }]);
  vi.spyOn(api.tabs, "get").mockImplementation(async () => ({ ...tab }));
  const grants = vi.spyOn(api.permissions, "contains").mockImplementation(async () => true);
  vi.spyOn(api.scripting, "executeScript").mockImplementation(async () => [
    { frameId: 0, documentId: state.documentId, result: "ready" },
  ]);
  return { grants, state, tab };
}

afterEach(() => {
  vi.restoreAllMocks();
  api.reset();
});

test("Network uses site access without webRequest, recording still requires it", async () => {
  const { grants } = setup();
  await target(7, signal, undefined, "network");
  expect(grants).toHaveBeenLastCalledWith({ origins: [`${origin}/*`] });
  await target(7, signal);
  expect(grants).toHaveBeenLastCalledWith({
    origins: [`${origin}/*`],
    permissions: ["webRequest"],
  });
});

test("Network keeps same-document routes but rejects same-address reloads and inactive tabs", async () => {
  const { tab, state } = setup();
  const page = await target(7, signal, undefined, "network");
  if (typeof page === "string") throw Error(page);
  tab.url = `${origin}/page2`;
  expect(await target(7, signal, page, "network")).toMatchObject({ documentId: "first" });
  state.documentId = "second";
  expect(await target(7, signal, page, "network")).toBe("changed");
  state.documentId = "first";
  tab.active = false;
  expect(await target(7, signal, page, "network")).toBe("unavailable");
});
