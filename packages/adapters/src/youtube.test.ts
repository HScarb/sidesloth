import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { captionsResultSchema } from "./schema";
import { type Player, parseEvents, pickTrack, readYouTube, type YouTubePage } from "./youtube";

// Shapes recorded from www.youtube.com on 2026-12-22; ids, tokens and text are made up.
const ID = "abcdefghijk";
const STICKY = "yt-player-sticky-caption";
const track = (languageCode: string, kind?: string) => ({
  baseUrl: `/api/timedtext?v=${ID}&expire=1&signature=s&key=yt8&lang=${languageCode}${kind ? `&kind=${kind}` : ""}`,
  languageCode,
  kind,
});
const request = (id: string, from = "request") =>
  `https://www.youtube.com/api/timedtext?v=${id}&lang=en&potc=1&pot=${from}-${id}&fmt=json3&c=WEB`;
const automatic = JSON.stringify({
  events: [
    { tStartMs: 0, dDurationMs: 211879, id: 1, wpWinPosId: 1, wsWinStyleId: 1 },
    { tStartMs: 100, dDurationMs: 200, segs: [{ utf8: "[Music]" }] },
    {
      tStartMs: 320,
      dDurationMs: 4260,
      wWinId: 1,
      segs: [{ utf8: "Cold" }, { utf8: " rooms", tOffsetMs: 239 }],
    },
    { tStartMs: 3790, dDurationMs: 790, wWinId: 1, aAppend: 1, segs: [{ utf8: "\n" }] },
    { tStartMs: 3800, dDurationMs: 2000, wWinId: 1, segs: [{ utf8: "leak\nheat" }] },
  ],
});

type Setup = { tracks?: object[]; on?: boolean; held?: string[]; requested?: string[] };
function setup({ tracks = [track("en", "asr")], on = false, held, requested = [] }: Setup = {}) {
  const requests = [...requested];
  const state = { videoId: ID, isAd: false, answers: true, on, held: held ?? [] };
  const saved = new Map([[STICKY, "false"]]);
  const player = {
    id: "movie_player",
    classList: { contains: (name: string) => name === "ad-showing" && state.isAd },
    getPlayerResponse: () => ({
      videoDetails: { videoId: state.videoId, title: "Cold rooms" },
      captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } },
    }),
    getAudioTrack: () => ({ captionTracks: state.held.map((url) => ({ url })) }),
    isSubtitlesOn: () => state.on,
    toggleSubtitles: vi.fn(() => {
      state.on = !state.on;
      saved.set(STICKY, String(state.on));
      if (state.on && state.answers) requests.push(request(ID));
    }),
  };
  const players: Player[] = [player];
  const fetch = vi.fn(async (url: string) => new Response(url.includes("pot=") ? automatic : ""));
  const page: YouTubePage = {
    players: () => players,
    requests: () => requests,
    fetch,
    storage: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => void saved.set(key, value),
      removeItem: (key) => void saved.delete(key),
    },
  };
  /** Runs the reader to its end and says how long that took on the page's clock. */
  const read = async () => {
    const start = Date.now();
    const pending = readYouTube(page, ID).then((result) => ({ result, ms: Date.now() - start }));
    await vi.runAllTimersAsync();
    return pending;
  };
  const sentToken = () => new URL(fetch.mock.calls.at(-1)?.[0] ?? "").searchParams.get("pot");
  return { player, players, fetch, state, saved, read, sentToken };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("automatic captions skip layout events and sound labels, and join words", () => {
  expect(parseEvents(automatic)).toEqual([
    { start: 0.32, end: 4.58, text: "Cold rooms" },
    { start: 3.8, end: 5.8, text: "leak heat" },
  ]);
});

test("the reader's track wins, then the site's default, then written over automatic captions", () => {
  const [asr, de, en] = [track("en", "asr"), track("de"), track("en")];
  const tracks = [asr, de, en];
  expect(pickTrack(tracks, { languageCode: "en", kind: "" }, 1)).toBe(en);
  expect(pickTrack(tracks, { languageCode: "en", kind: "asr" }, 1)).toBe(asr);
  expect(pickTrack(tracks, {}, 2)).toBe(en);
  expect(pickTrack(tracks, null)).toBe(de);
  expect(pickTrack([asr])).toBe(asr);
  expect(pickTrack([])).toBeUndefined();
});

test("the token the player holds comes first and is sent with the track's own address", async () => {
  const { player, fetch, read } = setup({
    held: [request("another-one", "held"), request(ID, "held")],
    requested: [request(ID)],
  });
  const { result, ms } = await read();
  expect(captionsResultSchema.parse(result)).toEqual({
    ok: true,
    captions: {
      title: "Cold rooms",
      lang: "en",
      isPrivate: false,
      cues: [
        { start: 0.32, end: 4.58, text: "Cold rooms" },
        { start: 3.8, end: 5.8, text: "leak heat" },
      ],
    },
  });
  const url = new URL(fetch.mock.calls[0]?.[0] ?? "");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    v: ID,
    kind: "asr",
    pot: `held-${ID}`,
    potc: "1",
    c: "WEB",
    fmt: "json3",
  });
  expect(ms).toBe(0);
  expect(player.toggleSubtitles).not.toHaveBeenCalled();
});

test("a token that shows up late, or only in a request, is used without touching captions", async () => {
  const late = setup();
  setTimeout(() => late.state.held.push(request(ID, "held")), 4000);
  expect((await late.read()).result.ok).toBe(true);
  expect(late.player.toggleSubtitles).not.toHaveBeenCalled();
  const asked = setup({ requested: [request("another-one"), request(ID)] });
  expect((await asked.read()).result.ok).toBe(true);
  expect(asked.sentToken()).toBe(`request-${ID}`);
});

test.each([true, false])(
  "without any token captions are switched once; state and preference are put back (on: %s)",
  async (on) => {
    const { read, state, saved } = setup({ on });
    expect((await read()).result.ok).toBe(true);
    expect(state.on).toBe(on);
    expect(saved.get(STICKY)).toBe("false");
  },
);

test("when no token ever comes, captions are put back and it ends inside the page's time limit", async () => {
  const { read, state, fetch, saved } = setup();
  state.answers = false;
  saved.delete(STICKY);
  const { result, ms } = await read();
  expect(result).toEqual({ ok: false, reason: "unavailable" });
  expect(ms).toBeLessThan(14_000);
  expect(state.on).toBe(false);
  expect(saved.has(STICKY)).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

test("an ad is reported at once, also when it starts while waiting for the token", async () => {
  const now = setup({ held: [request(ID, "held")] });
  now.state.isAd = true;
  expect(await now.read()).toEqual({ result: { ok: false, reason: "ad" }, ms: 0 });
  const later = setup();
  setTimeout(() => {
    later.state.isAd = true;
  }, 1000);
  expect((await later.read()).result).toEqual({ ok: false, reason: "ad" });
  expect(later.fetch).not.toHaveBeenCalled();
});

test("the home page's preview player and the previous video are never read", async () => {
  const { read, state, players, player } = setup({ held: [request(ID, "held")] });
  players.unshift({
    ...player,
    id: "inline-preview-player",
    classList: { contains: () => true },
    getPlayerResponse: () => ({ videoDetails: { videoId: "preview-vid" } }),
  });
  state.videoId = "old-video-1";
  setTimeout(() => {
    state.videoId = ID;
  }, 800);
  expect((await read()).result.ok).toBe(true);
  state.videoId = "old-video-1";
  expect((await read()).result).toEqual({ ok: false, reason: "unavailable" });
});

test("no tracks and addresses outside YouTube fail without a request", async () => {
  const none = setup({ tracks: [] });
  expect(await none.read()).toEqual({ result: { ok: false, reason: "no-captions" }, ms: 0 });
  const foreign = setup({
    held: [request(ID)],
    tracks: [{ baseUrl: "https://evil.test/api/timedtext" }],
  });
  expect((await foreign.read()).result).toEqual({ ok: false, reason: "unavailable" });
  expect(foreign.fetch).not.toHaveBeenCalled();
});

test("empty bodies, 5xx and lost connections get one more try; refusals do not", async () => {
  const cases: [() => Promise<Response>, number][] = [
    [async () => new Response(""), 2],
    [async () => new Response("x", { status: 503 }), 2],
    [() => Promise.reject(new TypeError("offline")), 2],
    [async () => new Response("x", { status: 429 }), 1],
    [async () => new Response("x", { status: 403 }), 1],
  ];
  for (const [answer, calls] of cases) {
    const { read, fetch } = setup({ held: [request(ID)] });
    fetch.mockImplementation(answer);
    expect((await read()).result).toEqual({ ok: false, reason: "unavailable" });
    expect(fetch).toHaveBeenCalledTimes(calls);
  }
});
