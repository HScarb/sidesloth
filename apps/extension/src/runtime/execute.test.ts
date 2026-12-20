import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { execute } from "./execute";
import type { Execution } from "./runtime";

const page = { url: "https://fixture.test/article?edition=1", tabId: 1, title: "Article" };
function question(): Execution {
  return {
    messages: [
      {
        id: "u",
        role: "user",
        metadata: { mode: "qa", createdAt: 1, windowId: 2 },
        parts: [
          { type: "text", text: "What changed?" },
          { type: "data-page", data: page },
        ],
      },
      {
        id: "a",
        role: "assistant",
        parts: [],
        metadata: {
          mode: "qa",
          createdAt: 1,
          updatedAt: 1,
          runId: "retry",
          turn: { status: "running" },
          calls: [],
          model: "test",
        },
      },
    ],
    provider: {
      kind: "openai-compatible",
      baseURL: "https://model.test/v1",
      mainModel: "test",
      apiKey: "",
      cheapModel: null,
    },
    signal: new AbortController().signal,
    onRead: vi.fn(),
    update: vi.fn(),
    progress: vi.fn(),
  };
}

afterEach(() => {
  fakeBrowser.reset();
  vi.restoreAllMocks();
});

test.each(["closed", "navigated", "moved"])("regeneration never reads a %s tab", async (change) => {
  const tab = await fakeBrowser.tabs.create({ url: page.url });
  const get = vi.spyOn(fakeBrowser.tabs, "get");
  if (change === "closed") get.mockRejectedValue(new Error("closed"));
  else
    get.mockImplementation(async () => ({
      ...tab,
      id: 1,
      windowId: change === "moved" ? 3 : 2,
      url: change === "moved" ? page.url : "https://fixture.test/article?edition=2",
    }));
  vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("en");
  const inject = vi.spyOn(fakeBrowser.scripting, "executeScript");
  const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network"));
  expect(await execute(question())).toEqual({
    status: "failed",
    kind: "error",
    pageError: "changed",
  });
  expect(inject).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});
