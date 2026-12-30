import { createFakeLlm, type FakeTurn } from "@sidesloth/llm/testing";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Browser, browser } from "wxt/browser";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { updatePreferences } from "../platform/preferences";
import { testTarget } from "../testing/models";
import type { VideoEvent, VideoRequest } from "./protocol";
import { abortXVideos, serveVideo } from "./serve";
import { loadVideoSettings, saveSummary, updateVideoSettings } from "./storage";

const URL_A = "https://www.youtube.com/watch?v=abcdefghijk";
const KEY_A = "youtube:abcdefghijk:1";
const answer = "概述。\n\n- **要点**：说明\n\n### 开头 [1]\n- 第二段 [2] [7]";

function setup() {
  let url = URL_A;
  let end = 90;
  let isPrivate = false;
  let gate = Promise.resolve();
  let turn: FakeTurn = {};
  const llm = createFakeLlm(() => ({ text: [answer], gate: () => gate, ...turn }));
  const captions = vi.fn(async () => ({
    documentId: "doc",
    result: {
      ok: true as const,
      captions: {
        title: "T",
        lang: "zh",
        isPrivate,
        cues: [
          { start: 0, end: 40, text: "先看窗缝" },
          { start: 50, end, text: "再看门底" },
        ],
      },
    },
  }));
  const services = {
    captions: captions as unknown as Parameters<typeof serveVideo>[1]["captions"],
    target: vi.fn(async () => ({ status: "ok" as const, target: testTarget() as never })),
    llm: () => llm,
    openOptions: vi.fn(async () => undefined),
    openPanel: vi.fn(async () => undefined),
  };
  vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("zh-CN");
  vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(async () => ({ url }) as Browser.tabs.Tab);

  const intro = vi.spyOn(fakeBrowser.scripting, "executeScript").mockImplementation(async () => [
    {
      frameId: 0,
      documentId: "doc",
      result: { key: `youtube:${new URL(url).searchParams.get("v")}:1`, text: "Lin's workshop" },
    },
  ]);

  const connect = (sender: object = {}) => {
    const events: VideoEvent[] = [];
    let receive: (message: unknown) => void = () => undefined;
    let leave: () => void = () => undefined;
    let close: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => {
      close = resolve;
    });
    const port = {
      sender: { id: browser.runtime.id, frameId: 0, tab: { id: 5 }, ...sender },
      onDisconnect: { addListener: (listener: () => void) => (leave = listener) },
      onMessage: { addListener: (l: typeof receive) => (receive = l), removeListener: vi.fn() },
      postMessage: (event: VideoEvent) => events.push(event),
      disconnect: vi.fn(() => close()),
    };
    serveVideo(port as unknown as Browser.runtime.Port, services);
    return { events, port, closed, send: (m: VideoRequest) => receive(m), leave: () => leave() };
  };
  const run = async (mode: "auto" | "user" | "fresh" = "auto", key = KEY_A) => {
    const box = connect();
    box.send({ type: "start", mode, key });
    await box.closed;
    return box.events;
  };
  return {
    run,
    connect,
    llm,
    captions,
    intro,
    services,
    hold: (until: Promise<void>) => {
      gate = until;
    },
    reply: (next: FakeTurn) => {
      turn = next;
    },
    set: (over: { url?: string; end?: number; isPrivate?: boolean }) => {
      url = over.url ?? url;
      end = over.end ?? end;
      isPrivate = over.isPrivate ?? isPrivate;
    },
  };
}

const home = "https://x.com/home";
const postId = "1999999999999999999";
const mediaId = "1999999999999999998";
const snapshot = {
  postId,
  mediaId,
  author: "Lin",
  url: `https://x.com/Lin/status/${postId}`,
  lang: "zh",
  duration: 90,
  cues: [
    { start: 0.16, end: 41, text: "字幕甲" },
    { start: 50, end: 89.8, text: "字幕乙" },
  ],
};
const select = () =>
  ({ type: "start-x", mode: "user", postId, mediaId, selectionId: crypto.randomUUID() }) as const;

async function setupX(enabled = true) {
  const env = setup();
  await updateVideoSettings({ x: enabled });
  let url = home;
  const navigate = (next: string) => {
    url = next;
    env.set({ url });
  };
  navigate(home);
  const probe = env.intro.mockImplementation(async () => [
    { frameId: 0, documentId: "doc", result: url },
  ]);
  const grant = vi.spyOn(fakeBrowser.permissions, "contains").mockImplementation(async () => true);
  const take = vi.spyOn(fakeBrowser.tabs, "sendMessage").mockImplementation(async () => snapshot);
  const connect = (sender: object = {}) => env.connect({ url, documentId: "doc", ...sender });
  const request = async (message: VideoRequest = select(), sender?: object) => {
    const box = connect(sender);
    box.send(message);
    await box.closed;
    return box.events;
  };
  return { ...env, navigate, probe, grant, take, connect, request };
}

test("X takes only the selected document's captions, then reuses them across home and detail", async () => {
  const { request, navigate, llm, captions, probe, take } = await setupX();
  const click = select();
  const events = await request(click);
  expect(take).toHaveBeenCalledExactlyOnceWith(
    5,
    { type: "take-x", selectionId: click.selectionId },
    { documentId: "doc" },
  );
  expect(events.at(-1)).toMatchObject({
    type: "done",
    cached: false,
    revision: expect.any(String),
  });
  expect(JSON.stringify(events)).toContain("[0:50](time:50)");
  expect(events.some((e) => e.type === "ready")).toBe(false);
  const content = llm.calls[0]?.messages[0]?.content;
  expect(content).toContain(`<page url="${snapshot.url}" title="X 视频">`);
  expect(content).toContain("字幕甲");
  expect(content).not.toContain(home);
  expect(content).not.toContain("Lin's workshop");
  expect(captions).not.toHaveBeenCalled();
  for (const [call] of probe.mock.calls) {
    expect(call.target).toEqual({ tabId: 5, documentIds: ["doc"] });
    expect(call.files).toBeUndefined();
  }
  const saved = JSON.stringify(await fakeBrowser.storage.local.get());
  expect(saved).toContain(`x:${postId}:${mediaId}:zh:`);
  expect(saved).not.toContain("字幕甲");
  expect(saved).not.toContain(snapshot.url);
  navigate(`${snapshot.url}?s=20`);
  take.mockImplementationOnce(async () => null);
  expect((await request()).at(-1)).toMatchObject({ type: "failed" });
  expect((await request()).at(-1)).toEqual({ ...events.at(-1), cached: true });
  expect(take).toHaveBeenCalledTimes(3);
  expect(llm.calls).toHaveLength(1);
});

test("X SPA navigation uses the live route, not the document's initial sender URL", async () => {
  const { request, navigate, llm } = await setupX();
  const explore = { url: "https://x.com/explore", origin: "https://x.com" };
  navigate(snapshot.url);
  expect((await request({ type: "messages" }, explore)).at(-1)).toMatchObject({ type: "messages" });
  expect((await request(select(), explore)).at(-1)).toMatchObject({ type: "done" });
  navigate(home);
  const previous = { url: "https://x.com/Other/status/77" };
  expect((await request(select(), previous)).at(-1)).toMatchObject({ type: "done", cached: true });
  navigate(previous.url);
  expect((await request(select(), { url: home })).at(-1)).toMatchObject({ type: "failed" });
  expect(llm.calls).toHaveLength(1);
});

test("X cache separates media, times, caption and answer languages; failed fresh keeps the old revision", async () => {
  const { request, take, reply, llm } = await setupX();
  const done = (await request()).at(-1);
  reply({ text: [] });
  expect((await request({ ...select(), mode: "fresh" })).at(-1)).toMatchObject({ reason: "empty" });
  expect((await request()).at(-1)).toEqual({ ...done, cached: true });
  reply({});
  for (const change of [
    { mediaId: "1999999999999999997" },
    { lang: "en" },
    { cues: snapshot.cues.map((cue) => ({ ...cue, start: cue.start + 0.1 })) },
    { cues: snapshot.cues.map((cue) => ({ ...cue, text: `${cue.text}修订` })) },
  ]) {
    const track = { ...snapshot, ...change };
    take.mockImplementationOnce(async () => track);
    expect((await request({ ...select(), mediaId: track.mediaId })).at(-1)).toMatchObject({
      type: "done",
      cached: false,
    });
  }
  await updatePreferences({ answerLanguage: "ja" });
  expect((await request()).at(-1)).toMatchObject({ type: "done", cached: false });
  expect(llm.calls).toHaveLength(7);
});

test("X only accepts messages, options and an exact manual selection from an enabled X document", async () => {
  const { request, take, services, navigate } = await setupX(false);
  expect(await request({ type: "messages" })).toEqual([{ type: "hidden" }]);
  expect(await request()).toEqual([{ type: "hidden" }]);
  await request({ type: "options" });
  expect(services.openOptions).not.toHaveBeenCalled();
  await updateVideoSettings({ x: true });
  expect((await request({ type: "messages" })).at(-1)).toMatchObject({ type: "messages" });
  await request({ type: "options" });
  expect(services.openOptions).toHaveBeenCalledOnce();
  for (const extra of [
    { key: KEY_A },
    { mode: "auto" },
    { model: "m" },
    { text: "answer" },
    { url: snapshot.url },
    { postId: "1".repeat(21) },
    { mediaId: 42 },
    { selectionId: "not-a-uuid" },
  ])
    await request({ ...select(), ...extra } as VideoRequest);
  await request({ type: "panel" });
  await request({ type: "auto", value: false });
  await request({ type: "show", value: false });
  await request({ type: "start", mode: "auto", key: KEY_A });
  await request(select(), { documentId: undefined });
  await request(select(), { url: URL_A });
  await request(select(), { origin: "https://x.com.example" });
  navigate("https://x.com/Lin/status/88");
  await request();
  navigate("https://x.com/search");
  await request();
  expect(services.openPanel).not.toHaveBeenCalled();
  expect(await loadVideoSettings()).toMatchObject({ auto: true, x: true });
  expect(take).not.toHaveBeenCalled();
});

test("X rejects mismatched identities, malformed, partial and truncated tracks before generation", async () => {
  const { request, take, llm } = await setupX();
  for (const invalid of [
    { postId: "42" },
    { mediaId: "42" },
    { author: "other" },
    { url: `${snapshot.url}?signed=1` },
    { lang: "zh:injected" },
    { duration: 110 },
    { duration: Infinity },
    { cues: [] },
    { cues: [{ start: 0, end: 90, text: " " }] },
    { cues: [{ start: 0, end: 90, text: "a".repeat(200_001) }] },
    // The track fits, but the space inserted between the last two cues wouldn't.
    {
      cues: [
        { start: 0, end: 70, text: "a".repeat(199_998) },
        { start: 71, end: 76, text: "b" },
        { start: 76, end: 89, text: "c" },
      ],
    },
    {
      cues: [
        { start: 0, end: 90, text: "a" },
        { start: 89, end: 88, text: "b" },
      ],
    },
  ]) {
    take.mockImplementationOnce(async () => ({ ...snapshot, ...invalid }));
    expect((await request()).at(-1)).toMatchObject({ type: "failed" });
  }
  expect(llm.calls).toHaveLength(0);
});

test("X rechecks the live route, top document, setting and access after waiting for the model", async () => {
  const { request, services, llm, probe, grant, take, navigate } = await setupX();
  for (const change of [
    () => navigate(snapshot.url),
    () =>
      probe.mockImplementationOnce(async () => [{ frameId: 0, documentId: "other", result: home }]),
    () =>
      probe.mockImplementationOnce(async () => [
        { frameId: 0, documentId: "doc", result: snapshot.url },
      ]),
    () => probe.mockRejectedValueOnce(new Error("revoked")),
    () => updateVideoSettings({ x: false }),
  ]) {
    services.target.mockImplementationOnce(async () => {
      await change();
      return { status: "ok", target: testTarget() as never };
    });
    expect((await request()).at(-1)?.type).not.toBe("done");
    navigate(home);
  }
  expect(services.target).toHaveBeenCalledTimes(5);
  await updateVideoSettings({ x: true });
  grant.mockImplementation(async () => false);
  await request();
  expect(take).toHaveBeenCalledTimes(5);
  expect(llm.calls).toHaveLength(0);
});

test("revoking X closes in-flight ports, including a pending claim; late work cannot write", async () => {
  const { connect, take, llm, hold } = await setupX();
  const held = Promise.withResolvers<void>();
  hold(held.promise);
  const first = connect();
  first.send(select());
  await vi.waitFor(() => expect(llm.calls).toHaveLength(1));
  const pending = Promise.withResolvers<typeof snapshot>();
  take.mockImplementationOnce(() => pending.promise);
  const other = connect({ tab: { id: 6 } });
  other.send(select());
  await vi.waitFor(() => expect(take).toHaveBeenCalledTimes(2));
  abortXVideos();
  expect(llm.calls[0]?.signal.aborted).toBe(true);
  expect(first.port.disconnect).toHaveBeenCalledOnce();
  expect(other.port.disconnect).toHaveBeenCalledOnce();
  pending.resolve(snapshot);
  held.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(first.events).toEqual([]);
  expect(other.events).toEqual([]);
  expect(llm.calls).toHaveLength(1);
  expect(await fakeBrowser.storage.local.get("video-summaries")).toEqual({});
});

beforeEach(() => fakeBrowser.reset());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("an opened video is summarized with real times, and shown again without another request", async () => {
  const { run, llm, captions, intro } = setup();
  const text = "概述。\n\n- **要点**：说明\n\n### 开头 [0:00](time:0)\n- 第二段 [0:50](time:50)";
  const events = await run();
  expect(events[0]).toEqual({ type: "ready", auto: true });
  expect(events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("")).toBe(text);
  const done = events.at(-1);
  expect(done).toEqual({
    type: "done",
    model: "test",
    cached: false,
    revision: expect.any(String),
  });
  const revision = done?.type === "done" && done.revision;
  expect(await run()).toEqual([
    { type: "ready", auto: true },
    { type: "text", text },
    { type: "done", model: "test", cached: true, revision },
  ]);
  expect(llm.calls).toHaveLength(1);
  expect(captions).toHaveBeenCalledTimes(1);
  expect(intro).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      target: { tabId: 5, documentIds: ["doc"] },
    }),
  );
  expect(llm.calls[0]?.messages[0]?.content).toContain("Lin's workshop");
  expect(JSON.stringify(await fakeBrowser.storage.local.get())).not.toContain("Lin's workshop");
  const fresh = (await run("fresh")).at(-1);
  expect(fresh).toMatchObject({ type: "done", revision: expect.any(String) });
  expect(fresh).not.toMatchObject({ revision });
  expect(llm.calls).toHaveLength(2);
});

test("a summary in another language is written again; one saved before languages were kept is not", async () => {
  const { run, llm } = setup();
  await saveSummary({ key: KEY_A, text: "old", model: "m" });
  expect((await run()).at(-1)).toMatchObject({ cached: true });
  await run("fresh");
  await updatePreferences({ answerLanguage: "ja" });
  expect((await run()).at(-1)).toMatchObject({ type: "done", cached: false });
  expect(llm.calls.at(-1)?.system).toContain('"ja"');
  expect((await run()).at(-1)).toMatchObject({ cached: true });
  expect(llm.calls).toHaveLength(2);
});

test("a saved summary is shown whatever model is chosen now, even none", async () => {
  const { run, services } = setup();
  await run();
  services.target.mockResolvedValue({ status: "ok", target: null as never });
  expect((await run()).at(-1)).toMatchObject({ type: "done", cached: true });
  expect((await run("fresh")).at(-1)).toEqual({ type: "failed", reason: "no-provider" });
});

test.each([
  ["off", {}],
  ["private", { isPrivate: true }],
  ["long", { end: 7201 }],
] as const)("%s: the model is asked only after a click", async (reason, over) => {
  const { run, set, llm, intro } = setup();
  if (reason === "off") await updateVideoSettings({ auto: false });
  set(over);
  expect((await run()).at(-1)).toEqual({ type: "manual", reason });
  expect(intro).not.toHaveBeenCalled();
  expect(llm.calls).toHaveLength(0);
  expect((await run("user")).at(-1)).toMatchObject({ type: "done" });
});

test("leaving stops the model at once and nothing is saved", async () => {
  const { connect, llm, run, hold } = setup();
  const held = Promise.withResolvers<void>();
  hold(held.promise);
  const box = connect();
  box.send({ type: "start", mode: "auto", key: KEY_A });
  await vi.waitFor(() => expect(llm.calls).toHaveLength(1));
  const seen = box.events.length;
  box.leave();
  held.resolve();
  expect(llm.calls[0]?.signal.aborted).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(box.events).toHaveLength(seen);
  await run();
  expect(llm.calls).toHaveLength(2);
});

test("the tab's own address decides: a slow one is waited for, another one is refused", async () => {
  const { run, set, llm } = setup();
  const other = "https://www.youtube.com/watch?v=other-video";
  setTimeout(() => set({ url: other }), 100);
  expect((await run("auto", "youtube:other-video:1")).at(-1)).toMatchObject({ type: "done" });
  vi.useFakeTimers();
  const refused = run("fresh");
  await vi.advanceTimersByTimeAsync(2000);
  expect(await refused).toEqual([{ type: "failed", reason: "changed" }]);
  expect(llm.calls).toHaveLength(1);
});

test("captions that arrive after the tab moved on are not sent to the model", async () => {
  const { run, set, llm, captions } = setup();
  const read = captions.getMockImplementation();
  captions.mockImplementation(async () => {
    set({ url: "https://www.youtube.com/watch?v=other-video" });
    return (read as NonNullable<typeof read>)();
  });
  expect((await run()).at(-1)).toEqual({ type: "failed", reason: "changed" });
  expect(llm.calls).toHaveLength(0);
});

test.each([
  [{ finish: "length", usage: { outputTokens: 3000 } }, "cut-off", "length, 3000 output tokens"],
  [{ finish: "content-filter" }, "filtered", "content-filter"],
  [{ text: [] }, "empty", "stop"],
  [{ error: "rate-limit" }, "rate-limit", "fake rate-limit"],
] as const)("a failed answer says what exactly went wrong: %o", async (turn, reason, detail) => {
  const { run, reply } = setup();
  reply(turn);
  expect((await run()).at(-1)).toEqual({ type: "failed", reason, detail });
  reply({});
  expect((await run()).at(-1)).toMatchObject({ type: "done", cached: false });
});

test("an unexpected error is shown with its message", async () => {
  const { run, services } = setup();
  services.target.mockRejectedValue(new Error("storage is gone"));
  expect((await run()).at(-1)).toEqual({
    type: "failed",
    reason: "unknown",
    detail: "storage is gone",
  });
});

test("only the main frame of a tab in this extension is served", () => {
  const { connect } = setup();
  for (const sender of [{ id: "another" }, { frameId: 3 }, { tab: undefined }])
    expect(connect(sender).port.disconnect).toHaveBeenCalled();
  expect(connect().port.disconnect).not.toHaveBeenCalled();
});

test("the box can switch automatic summaries off and hide itself on its own site only", async () => {
  const { connect, run, llm } = setup();
  for (const request of [
    { type: "auto", value: false },
    { type: "show", value: false },
  ] as const) {
    const box = connect();
    box.send(request);
    await box.closed;
  }
  expect(await loadVideoSettings()).toEqual({
    auto: false,
    youtube: false,
    bilibili: true,
    x: false,
  });
  expect(await run("user")).toEqual([{ type: "hidden" }]);
  expect(llm.calls).toHaveLength(0);
});

test("legacy summaries and requests still open the panel without handing off text", async () => {
  const { connect, services, run } = setup();
  await browser.storage.local.set({ "video-summaries": [{ key: KEY_A, text: "old", model: "m" }] });
  expect((await run()).at(-1)).toEqual({ type: "done", cached: true, model: "m" });
  const box = connect();
  box.send({ type: "panel" });
  expect(services.openPanel).toHaveBeenCalledWith({ id: 5 });
  await box.closed;
  expect(await browser.storage.session.get(null)).toEqual({});
});

test("a trusted source opens the panel immediately and leaves only the selected chapter reference", async () => {
  const { connect, services, run, llm } = setup();
  const tab = { id: 5, windowId: 9, url: URL_A };
  const done = (await run()).at(-1);
  if (done?.type !== "done" || !done.revision) throw new Error("missing completed revision");
  const revision = done.revision;
  const box = connect({ tab, documentId: "doc" });
  const handoff = { key: KEY_A, revision, chapterIndex: 0, text: "forged", start: 7, tabId: 42 };
  box.send({ type: "panel", handoff });
  expect(services.openPanel).toHaveBeenCalledWith(tab);
  await box.closed;
  expect(await browser.storage.session.get(null)).toEqual({
    "panel:video:9": {
      at: expect.any(Number),
      tabId: 5,
      documentId: "doc",
      key: KEY_A,
      revision,
      chapterIndex: 0,
    },
  });
  expect(llm.calls).toHaveLength(1);
});

test("a different video or document during introduction reading cancels the summary", async () => {
  const { run, llm, intro } = setup();
  for (const [documentId, key] of [
    ["other", KEY_A],
    ["doc", "youtube:other-video:1"],
  ] as const) {
    intro.mockImplementationOnce(async () => [
      { frameId: 0, documentId, result: { key, text: "Wrong video" } },
    ]);
    expect((await run()).at(-1)).toEqual({ type: "failed", reason: "changed" });
  }
  expect(llm.calls).toHaveLength(0);
});
