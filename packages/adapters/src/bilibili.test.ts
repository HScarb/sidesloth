import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { pickTrack, readBilibili } from "./bilibili";
import { captionsResultSchema } from "./schema";

// Shapes recorded from www.bilibili.com on 2026-12-22; ids, signatures and text are made up.
const AID = 1177;
const BVID = "BV1234567890";
const spoken = (cid: number) => ({
  lan: "ai-zh",
  type: 1,
  ai_type: 0,
  subtitle_url: `//aisubtitle.hdslb.com/bfs/ai_subtitle/prod/${AID}${cid}f7aa?auth_key=1`,
});
const translated = {
  lan: "ai-en",
  type: 1,
  ai_type: 1,
  subtitle_url: "//aisubtitle.hdslb.com/bfs/ai_subtitle/prod/e93a",
};
const signed = (cid: number) =>
  `https://api.bilibili.com/x/player/wbi/v2?aid=${AID}&cid=${cid}&w_rid=made-up&wts=1`;
const body = {
  body: [
    { from: 0, to: 0.04, content: "♪" },
    { from: 0.04, to: 1.2, content: "先看窗缝" },
    { from: 40, to: 42, content: "再看门底" },
  ],
};
const listed = (...subtitles: object[]) => ({ subtitle: { subtitles } });

function setup(info: object, requests = [signed(501), signed(502)]) {
  const playing = { bvid: BVID, aid: AID, cid: 501, p: 1 };
  const json = (value: unknown) => new Response(JSON.stringify(value));
  const fetch = vi.fn(async (url: string, _init: RequestInit) =>
    url.includes("/x/player/") ? json({ code: 0, data: info }) : json(body),
  );
  const page = { manifest: () => playing, requests: () => requests, fetch, title: () => "老房子" };
  const read = async (part = 1, id = BVID) => {
    const pending = readBilibili(page, { site: "bilibili", id, part });
    await vi.runAllTimersAsync();
    return pending;
  };
  return { fetch, playing, read };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("uploaded captions come first, then the spoken language, then a translation", () => {
  const uploaded = { lan: "zh-CN", subtitle_url: "//i0.hdslb.com/bfs/subtitle/a.json" };
  expect(pickTrack([translated, spoken(501), uploaded])).toBe(uploaded);
  expect(pickTrack([translated, spoken(501)])).toMatchObject({ lan: "ai-zh" });
  expect(pickTrack([translated])).toBe(translated);
});

test("the player's signed request is sent again as it is, and the login goes only to the site", async () => {
  const { fetch, read } = setup(listed(translated, spoken(501)));
  expect(captionsResultSchema.parse(await read())).toEqual({
    ok: true,
    captions: {
      title: "老房子",
      lang: "zh",
      isPrivate: false,
      cues: [
        { start: 0.04, end: 1.2, text: "先看窗缝" },
        { start: 40, end: 42, text: "再看门底" },
      ],
    },
  });
  expect(fetch.mock.calls).toEqual([
    [signed(501), { credentials: "include" }],
    [`https:${spoken(501).subtitle_url}`, { credentials: "omit" }],
  ]);
  expect((await read(1, `av${AID}`)).ok).toBe(true);
});

test("after switching parts it waits until the player plays the part in the address", async () => {
  const { fetch, playing, read } = setup(listed(spoken(502)));
  setTimeout(() => Object.assign(playing, { cid: 502, p: 2 }), 600);
  expect((await read(2)).ok).toBe(true);
  expect(fetch.mock.calls[0]?.[0]).toBe(signed(502));
  fetch.mockClear();
  expect(await read(3)).toEqual({ ok: false, reason: "unavailable" });
  expect(fetch).not.toHaveBeenCalled();
});

test("without the player's signed request nothing is sent", async () => {
  const { fetch, read } = setup(listed(spoken(501)), [
    `https://api.bilibili.com/x/player/wbi/v2?aid=${AID}&cid=501`,
    `https://evil.test/x/player/wbi/v2?cid=501&w_rid=1`,
    signed(999),
  ]);
  expect(await read()).toEqual({ ok: false, reason: "unavailable" });
  expect(fetch).not.toHaveBeenCalled();
});

test("captions of another video or from another host are not downloaded", async () => {
  for (const track of [spoken(999), { lan: "zh-CN", subtitle_url: "https://evil.test/a.json" }]) {
    const { fetch, read } = setup(listed(track));
    expect(await read()).toEqual({ ok: false, reason: "unavailable" });
    expect(fetch).toHaveBeenCalledTimes(1);
  }
});

test("a missing login and missing captions are told apart", async () => {
  expect(await setup({ need_login_subtitle: true, ...listed() }).read()).toEqual({
    ok: false,
    reason: "login-required",
  });
  expect(await setup({ need_login_subtitle: false, ...listed() }).read()).toEqual({
    ok: false,
    reason: "no-captions",
  });
});
