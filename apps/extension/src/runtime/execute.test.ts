import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { fakeDoc } from "../testing/fake-page-access";
import { testTarget } from "../testing/models";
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
    target: testTarget(),
    signal: new AbortController().signal,
    onRead: vi.fn(),
    file: async () => undefined,
    update: vi.fn(),
    progress: vi.fn(),
  };
}

afterEach(() => {
  vi.useRealTimers();
  fakeBrowser.reset();
  vi.restoreAllMocks();
});

test("a closed page does not prevent citing a second tab, even when discarded", async () => {
  const job = question();
  const other = { tabId: 9, title: "Other", url: "https://other.test/" };
  job.messages[0]?.parts.push({ type: "data-page", data: other });
  const tab = {
    ...(await fakeBrowser.tabs.create({ url: other.url })),
    id: 9,
    windowId: 2,
    discarded: true,
  };
  vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(async (id) => {
    if (id !== 9) throw Error("closed");
    return { ...tab };
  });
  const reload = vi.spyOn(fakeBrowser.tabs, "reload").mockImplementation(async () => {
    tab.discarded = false;
    await fakeBrowser.tabs.onUpdated.trigger(9, { status: "complete" }, tab);
  });
  vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("en");
  vi.spyOn(fakeBrowser.scripting, "executeScript").mockImplementation(async () => [
    {
      frameId: 0,
      documentId: "other-doc",
      result: { ok: true, doc: fakeDoc(other.url, ["Content"]) },
    },
  ]);
  await fakeBrowser.storage.local.set({
    providers: { version: 2, providers: [job.target.provider] },
    preferences: { uiLanguage: "zh-CN", systemPrompt: "Conclusion first." },
  });
  vi.spyOn(fakeBrowser.permissions, "contains").mockImplementation(async () => true);
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(
        'data: {"id":"test","object":"chat.completion.chunk","created":1,"model":"test","choices":[{"index":0,"delta":{"content":"Text [1]"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } },
      ),
    );
  expect(await execute(job)).toEqual({
    status: "done",
    skippedPages: [{ tabId: 1, title: page.title, error: "changed" }],
  });
  const sent = String(request.mock.calls[0]?.[1]?.body);
  expect(sent).toContain("zh-CN");
  expect(sent).toContain("Conclusion first.");
  expect(reload).toHaveBeenCalledExactlyOnceWith(9);
  expect(job.onRead).toHaveBeenCalledWith("https://fixture.test");
  expect(job.onRead).toHaveBeenCalledWith("https://other.test");
  expect(job.update).toHaveBeenCalledWith(
    [
      {
        type: "data-sources",
        data: [expect.objectContaining({ ...other, documentId: "other-doc", label: 1 })],
      },
    ],
    [],
    false,
  );
});

test("when no page can be read, the excerpts are enough to answer from", async () => {
  const job = question();
  job.messages[0]?.parts.push({
    type: "data-excerpt",
    data: { ...page, n: 1, text: "Selected words", documentId: null },
  });
  vi.spyOn(fakeBrowser.tabs, "get").mockRejectedValue(new Error("closed"));
  vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("en");
  vi.spyOn(fakeBrowser.permissions, "contains").mockImplementation(async () => true);
  await fakeBrowser.storage.local.set({
    providers: { version: 2, providers: [job.target.provider] },
  });
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(
        'data: {"id":"test","object":"chat.completion.chunk","created":1,"model":"test","choices":[{"index":0,"delta":{"content":"Text"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } },
      ),
    );
  expect(await execute(job)).toEqual({
    status: "done",
    skippedPages: [{ tabId: 1, title: page.title, error: "changed" }],
  });
  expect(String(request.mock.calls[0]?.[1]?.body)).toContain("Selected words");
});

test("an attached image and text are read from the store and sent, even without any page", async () => {
  const job = question();
  const data = {
    id: "i",
    kind: "image",
    name: "chart.png",
    mediaType: "image/png",
    bytes: 3,
  } as const;
  const csv = { ...data, id: "t", kind: "text", name: "a.csv", mediaType: "text/csv" } as const;
  const stored: Record<string, Blob> = { i: new Blob(["png"]), t: new Blob(["数,2"]) };
  for (const file of [data, csv]) job.messages[0]?.parts.push({ type: "data-file", data: file });
  vi.spyOn(fakeBrowser.tabs, "get").mockRejectedValue(new Error("closed"));
  vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("en");
  vi.spyOn(fakeBrowser.permissions, "contains").mockImplementation(async () => true);
  await fakeBrowser.storage.local.set({
    providers: { version: 2, providers: [job.target.provider] },
  });
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}"));
  await execute({ ...job, file: async (id) => stored[id] });
  const { target } = job;
  const { model } = target;
  const blind = {
    ...target,
    model: { ...model, prefs: { ...model.prefs, images: "no" as const } },
  };
  await execute({ ...job, target: blind, file: async (id) => stored[id] });
  const [sent, without] = request.mock.calls.map((call) => String(call[1]?.body));
  expect(sent).toContain('{"url":"data:image/png;base64,cG5n"}');
  expect(sent).toContain("数,2");
  expect(without).not.toContain("cG5n");
  expect(without).toContain("omitted");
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

test.each([true, false])(
  "only fixed summaries read a video introduction (summary: %s)",
  async (summary) => {
    const job = question();
    const url = "https://www.bilibili.com/video/BV1234567890?p=2";
    const user = job.messages[0];
    if (!user || !("windowId" in user.metadata)) throw Error("Missing user");
    if (summary) user.metadata.kind = "summary";
    user.parts[1] = { type: "data-page", data: { ...page, url } };
    const tab = {
      ...(await fakeBrowser.tabs.create({ url })),
      id: 1,
      windowId: 2,
      discarded: false,
      status: "complete" as const,
    };
    vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(async () => tab);
    vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("en");
    vi.spyOn(fakeBrowser.permissions, "contains").mockImplementation(async () => true);
    await fakeBrowser.storage.local.set({
      providers: { version: 2, providers: [job.target.provider] },
    });
    const captions = {
      title: "Cold rooms",
      lang: "en",
      isPrivate: false,
      cues: [{ start: 0, end: 61, text: "Check the door" }],
    };
    const inject = vi
      .spyOn(fakeBrowser.scripting, "executeScript")
      .mockImplementation(async (options) => {
        const file = "files" in options && options.files?.[0];
        const result =
          file === "/captions.js"
            ? { ok: true, captions }
            : { key: "bilibili:BV1234567890:2", text: "Workshop intro" };
        return [{ frameId: 0, documentId: "doc", result }];
      });
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          'data: {"id":"test","object":"chat.completion.chunk","created":1,"model":"test","choices":[{"index":0,"delta":{"content":"Text"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { headers: { "Content-Type": "text/event-stream" } },
        ),
      );
    expect(await execute(job)).toEqual({ status: "done" });
    const sent = String(request.mock.calls[0]?.[1]?.body);
    expect(sent).toContain("Check the door");
    expect(sent.includes("Workshop intro")).toBe(summary);
    expect(inject).toHaveBeenCalledTimes(summary ? 2 : 1);
  },
);
