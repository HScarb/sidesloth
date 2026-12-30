// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isCompleteXTrack, matchVideo, readXTrack, type XSnapshot, xRoute, xVideo } from "./index";

const postId = "1234567890123456789";
const mediaId = "1234567890123456790";
const author = "Lab_2";
const url = `https://x.com/${author}/status/${postId}`;
const poster = `https://pbs.twimg.com/amplify_video_thumb/${mediaId}/img/frame.jpg?name=small`;
const source = { author, url, postId, mediaId };
const snapshot: XSnapshot = {
  ...source,
  duration: 186.5,
  lang: "zh",
  cues: [
    { start: 0.16, end: 5, text: "第一 句" },
    { start: 4, end: 186.283, text: "第二句" },
  ],
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// Desktop X detail and nested quote structure from the plan, with replacement IDs and text.
function player() {
  document.body.innerHTML = `<main><article>
    <a href="/${author}/status/${postId}?s=20">12:00</a>
    <a href="/other/status/1/analytics"></a><a href="/other/status/2/quotes"></a>
    <div role="group"><video poster="${poster}"><track src="data:,WEBVTT"></video></div>
    <article><video poster="${poster}"></video></article>
  </article></main>`;
  const [video, quote] = document.querySelectorAll("video");
  if (!video || !quote) throw new Error("missing fixture");
  const article = video.closest("article");
  if (!article) throw new Error("missing article");
  return { video, quote, article };
}

it("matches only X home and ordinary post routes without treating them as a single player", () => {
  expect(xRoute("https://x.com/home?tab=following")).toBe("home");
  expect(xRoute(`${url}/?s=20#top`)).toBe(postId);
  expect(matchVideo(url)).toBeNull();
  for (const invalid of [
    "not a URL",
    "https://x.com/home/other",
    "https://x.com/search",
    "https://x.com/invalid-name/status/1",
    "https://x.com:1234/home",
    "https://x.com.example/home",
    url.replace("https:", "http:"),
    `${url}00`,
    `${url}/video/1`,
    `${url}/analytics`,
  ])
    expect(xRoute(invalid)).toBeNull();
});

it("never borrows a parent post or a quote link and strips tracking parameters", () => {
  const { article, video, quote } = player();
  expect(xVideo(quote)).toBeNull();
  quote.insertAdjacentHTML("afterend", '<a href="/Other/status/7">today</a>');
  expect(xVideo(quote)).toMatchObject({ author: "Other", postId: "7" });
  article.insertAdjacentHTML("beforeend", `<a href="${url}#top"></a>`);
  expect(xVideo(video)).toEqual(source);
  article.insertAdjacentHTML("beforeend", '<a href="/Lab_2/status/7"></a>');
  expect(xVideo(video)).toBeNull();
  document.body.append(video);
  expect(xVideo(video)).toBeNull();
});

it("requires a direct X link and a recognized media path, independent of the post ID", () => {
  const { article, video } = player();
  for (const invalid of [
    "",
    poster.replace("https:", "http:"),
    poster.replace(".com/", ".com.example/"),
    poster.replace("amplify_video_thumb", "ext_tw_video_thumb"),
    poster.replace(mediaId, `${mediaId}00`),
    poster.replace(mediaId, "bad"),
    `https://pbs.twimg.com/?src=/amplify_video_thumb/${mediaId}/file`,
  ]) {
    video.setAttribute("poster", invalid);
    expect(xVideo(video)).toBeNull();
  }
  video.setAttribute("poster", poster.replace(mediaId, "8"));
  expect(xVideo(video)).toEqual({ ...source, mediaId: "8" });
  article.querySelector("a")?.setAttribute("href", "https://other.test/Lab_2/status/1");
  expect(xVideo(video)).toBeNull();
});

it("binds two distinct players in one post but not a duplicate media ID", () => {
  const { video, article } = player();
  const second = document.createElement("video");
  article.append(second);
  second.setAttribute("poster", poster.replace(mediaId, "9"));
  expect(xVideo(video)).toEqual(source);
  expect(xVideo(second)).toEqual({ ...source, mediaId: "9" });
  second.setAttribute("poster", poster);
  expect(xVideo(video)).toBeNull();
  expect(xVideo(second)).toBeNull();
});

function cue(startTime: number, endTime: number, plain: string, text = "<c>raw</c>") {
  return { startTime, endTime, text, getCueAsHTML: vi.fn(() => ({ textContent: plain })) };
}

function subtitles(cues: ReturnType<typeof cue>[] | null) {
  const { video } = player();
  const track = Object.assign(new EventTarget(), {
    kind: "subtitles",
    language: "zh",
    label: "zh (auto-generated)",
    mode: "showing",
    cues,
  });
  const tracks = Object.assign([track], { events: new EventTarget() });
  Object.assign(tracks, {
    addEventListener: tracks.events.addEventListener.bind(tracks.events),
    removeEventListener: tracks.events.removeEventListener.bind(tracks.events),
  });
  Object.defineProperties(video, {
    textTracks: { value: tracks },
    duration: { value: snapshot.duration, writable: true },
  });
  const controller = new AbortController();
  const read = () => readXTrack(video, track as unknown as TextTrack, controller.signal);
  return { video, track, tracks, controller, read };
}

const full = () => [cue(0.16, 5, " 第一\n 句 "), cue(4, 186.283, "第二句")];

it("reads only parsed text, drops blanks and exact duplicates, preserves overlaps and stable ties", async () => {
  const { read } = subtitles([
    cue(4, 186.283, "第二句"),
    cue(4, 186.283, "同时"),
    ...full(),
    cue(6, 7, "\n "),
  ]);
  const result = read();
  await vi.advanceTimersByTimeAsync(1000);
  expect(await result).toEqual({
    ...snapshot,
    cues: [...snapshot.cues, { start: 4, end: 186.283, text: "同时" }],
  });
  expect(vi.getTimerCount()).toBe(0);
});

it("waits for a stable count, including cues appended silently after cuechange", async () => {
  const { read, track } = subtitles([]);
  const done = vi.fn();
  const result = read().then(done);
  await vi.advanceTimersByTimeAsync(100);
  track.cues = full();
  track.dispatchEvent(new Event("cuechange"));
  await vi.advanceTimersByTimeAsync(10);
  expect(done).not.toHaveBeenCalled();
  track.cues.splice(1, 0, cue(1, 3, "补入"));
  await vi.advanceTimersByTimeAsync(4890);
  await result;
  expect(done.mock.calls[0]?.[0]?.cues).toHaveLength(3);
});

it("rechecks a silent fill even when no active cue changes", async () => {
  const { read, track } = subtitles([]);
  const result = read();
  track.cues = full();
  await vi.advanceTimersByTimeAsync(1000);
  expect(vi.getTimerCount()).toBe(0);
  expect(await result).toEqual(snapshot);
});

it("reacts to the selected track loading even if an earlier sample was partial", async () => {
  const { video, track, read } = subtitles([cue(12, 38, "片段")]);
  const result = read();
  await vi.advanceTimersByTimeAsync(50);
  track.cues = full();
  video.querySelector("track")?.dispatchEvent(new Event("load"));
  await vi.advanceTimersByTimeAsync(250);
  expect(vi.getTimerCount()).toBe(0);
  expect(await result).toEqual(snapshot);
});

it("waits for metadata but rejects a track replaced before the deadline", async () => {
  const { track, read, video } = subtitles(full());
  Object.defineProperty(video, "duration", { value: NaN });
  const result = read();
  await vi.advanceTimersByTimeAsync(1000);
  Object.defineProperty(video, "duration", { value: snapshot.duration });
  video.dispatchEvent(new Event("loadedmetadata"));
  await vi.advanceTimersByTimeAsync(500);
  expect(vi.getTimerCount()).toBe(0);
  expect(await result).toEqual(snapshot);
  track.cues = [];
  const unstable = read();
  await vi.advanceTimersByTimeAsync(4800);
  track.cues = full();
  track.dispatchEvent(new Event("cuechange"));
  await vi.advanceTimersByTimeAsync(100);
  track.cues.push(cue(178, 185, "仍在增长"));
  await vi.advanceTimersByTimeAsync(100);
  expect(await unstable).toBeNull();
});

it("finishes a sliced read on Chrome versions without scheduler.yield", async () => {
  vi.stubGlobal("scheduler", {});
  vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValue(5);
  const result = subtitles(full()).read();
  await vi.advanceTimersByTimeAsync(500);
  expect(await result).toEqual(snapshot);
});

it("stops between slices when the selection is cancelled", async () => {
  const cues = full();
  const { read, controller } = subtitles(cues);
  vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValue(5);
  const pause = vi.fn(async () => controller.abort());
  vi.stubGlobal("scheduler", { yield: pause });
  const result = read();
  await vi.advanceTimersByTimeAsync(5000);
  expect(await result).toBeNull();
  expect(pause).toHaveBeenCalledOnce();
  expect(cues[0]?.getCueAsHTML).not.toHaveBeenCalled();
});

it("does not enable CC or assume a placeholder VTT, empty list or partial track is complete", async () => {
  for (const cues of [null, [], [cue(12, 38, "片段")]]) {
    const { read, track } = subtitles(cues);
    track.mode = "disabled";
    const result = read();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await result).toBeNull();
    expect(track.mode).toBe("disabled");
    expect(vi.getTimerCount()).toBe(0);
  }
});

it("drops a reused player or a replaced track, even when its language matches", async () => {
  for (const replaceTrack of [true, false]) {
    const { video, read, track, tracks } = subtitles(full());
    const result = read();
    if (replaceTrack) tracks.splice(0, 1, Object.assign(new EventTarget(), { ...track }));
    else video.setAttribute("poster", poster.replace(mediaId, "9"));
    tracks.events.dispatchEvent(new Event("change"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(await result).toBeNull();
  }
});

it("releases the wait on abort and ignores late cues", async () => {
  const { controller, track, read } = subtitles([]);
  const result = read();
  controller.abort();
  expect(await result).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  const late = cue(0, 186, "late");
  track.cues = [late];
  track.dispatchEvent(new Event("cuechange"));
  expect(await read()).toBeNull();
  expect(late.getCueAsHTML).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds the raw count and UTF-8 bytes before parsing any cue", async () => {
  const first = cue(0, 2, "start");
  for (const cues of [
    Array(10_001).fill(first),
    [first, cue(1, 186, "end", "字".repeat(700_000))],
  ]) {
    const result = subtitles(cues).read();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await result).toBeNull();
    expect(first.getCueAsHTML).not.toHaveBeenCalled();
  }
});

it("rejects non-caption tracks and never falls back to raw text on a parse failure", async () => {
  const bad = cue(0, 186, "", "not parsed");
  bad.getCueAsHTML.mockImplementation(() => {
    throw new Error("invalid cue");
  });
  const { track, read } = subtitles([bad]);
  track.kind = "metadata";
  expect(await read()).toBeNull();
  expect(bad.getCueAsHTML).not.toHaveBeenCalled();
  track.kind = "captions";
  const result = read();
  await vi.advanceTimersByTimeAsync(5000);
  expect(await result).toBeNull();
  expect(bad.getCueAsHTML).toHaveBeenCalledOnce();
});

it("rejects a changed source or unbounded language in a transported snapshot", () => {
  for (const changes of [
    { url: `${url}?tracking` },
    { author: "Other" },
    { postId: "7" },
    { mediaId: "a" },
    { lang: "not:a:language" },
    { lang: "a".repeat(36) },
  ])
    expect(isCompleteXTrack({ ...snapshot, ...changes })).toBe(false);
});

it("rejects invalid, unsorted, over-budget or incomplete snapshots at either boundary", () => {
  const valid = (start: number, end: number, text = "text", duration = 100) =>
    isCompleteXTrack({ ...snapshot, duration, cues: [{ start, end, text }] });
  expect(isCompleteXTrack(snapshot)).toBe(true);
  expect(valid(10, 90, "x".repeat(200_000))).toBe(true);
  expect(valid(10, 90, "x".repeat(200_001))).toBe(false);
  expect(valid(0, 100, "  ")).toBe(false);
  expect(valid(0, 100, "text", Infinity)).toBe(false);
  expect(valid(0, 100, "text", NaN)).toBe(false);
  expect(valid(15, 985, "text", 1000)).toBe(true);
  expect(valid(15.01, 985, "text", 1000)).toBe(false);
  for (const [start, end] of [
    [10.01, 100],
    [0, 89.99],
    [-1, 100],
    [NaN, 100],
    [0, Infinity],
    [0, 120],
  ] as const) {
    expect(valid(start, end)).toBe(false);
  }
  for (const cues of [
    [],
    [...snapshot.cues].reverse(),
    Array(10_001).fill(snapshot.cues[0]),
    [{ start: 0, end: 0, text: "bad" }, ...snapshot.cues],
  ]) {
    expect(isCompleteXTrack({ ...snapshot, cues })).toBe(false);
  }
});
