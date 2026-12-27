// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { videoIntro } from "./intro";
import type { VideoRef } from "./types";

const yt: VideoRef = { site: "youtube", id: "abcdefghijk", part: 1 };
const bili: VideoRef = { site: "bilibili", id: "BV1GJ411x7h7", part: 2 };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

// Structure adapted from ImprovedTube's appearance.js and appearance/details/details.css.
function youtube() {
  const url = vi
    .spyOn(document, "URL", "get")
    .mockReturnValue(`https://www.youtube.com/watch?v=${yt.id}`);
  document.body.innerHTML = `<ytd-watch-flexy><div id="movie_player"></div>
    <div id="below"><ytd-watch-metadata>
      <div id="title"><h1>Field notes</h1></div>
      <div id="channel-name"><a>Lab</a></div><button>Subscribed</button>
      <div id="description-inline-expander"><yt-attributed-string><p>Field notes</p>
        <p>First <a href="https://example.org/">experiment</a></p><p>Second</p>
        <textarea>secret</textarea><form>draft</form><span contenteditable>private</span>
        <span role="button">more</span></yt-attributed-string><button>Expand</button></div>
    </ytd-watch-metadata><div id="comments">Comments</div></div>
    <div id="secondary"><div id="channel-name"><a>Other</a></div></div></ytd-watch-flexy>`;
  const details = { videoId: yt.id, title: "Field notes" };
  Object.assign(document.getElementById("movie_player") ?? {}, {
    getPlayerResponse: () => ({ videoDetails: details }),
  });
  return { url, details };
}

// Public desktop HTML for BV1GJ411x7h7, with replacement text and a second part.
function bilibili() {
  vi.spyOn(document, "URL", "get").mockReturnValue(
    `https://www.bilibili.com/video/${bili.id}/?p=2`,
  );
  document.body.innerHTML = `<h1 class="video-title">实验</h1>
    <div class="up-detail"><a class="up-name">研究所</a><a>发消息</a></div>
    <div id="v_desc"><div class="basic-desc-info"><span class="desc-info-text">简介一\n简介二</span></div>
    <ul class="subtitle-maker-list"><li>字幕制作者</li></ul></div><aside>相关推荐</aside>`;
  const manifest = { bvid: bili.id, aid: 42, cid: 7, p: 2 };
  const state = { p: 2, cid: 7, videoData: { bvid: bili.id, title: "实验" } };
  vi.stubGlobal("player", { getManifest: () => manifest });
  vi.stubGlobal("__INITIAL_STATE__", state);
  return { manifest, state };
}

it("reads only the current watch introduction, once per paragraph, without expanding it", async () => {
  youtube();
  const click = vi.spyOn(HTMLElement.prototype, "click");
  expect(await videoIntro(document, yt)).toBe("Field notes\nLab\nFirst experiment\nSecond");
  expect(click).not.toHaveBeenCalled();
});

it("reads the inline description without depending on a particular text renderer", async () => {
  youtube();
  const description = document.querySelector("#description-inline-expander");
  const expand = document.createElement("span");
  expand.id = "expand";
  expand.textContent = "More";
  description?.replaceChildren("North", document.createElement("br"), "South", expand);
  expect(await videoIntro(document, yt)).toBe("Field notes\nLab\nNorth\nSouth");
});

it("requires both the current player and the matching rendered title", async () => {
  const { details } = youtube();
  details.videoId = "12345678901";
  expect(await videoIntro(document, yt)).toBe("");
  details.videoId = yt.id;
  details.title = "Next video";
  expect(await videoIntro(document, yt)).toBe("");
});

it("drops a read when navigation overlaps text extraction", async () => {
  const { url } = youtube();
  const reading = videoIntro(document, yt);
  url.mockReturnValue("https://www.youtube.com/watch?v=12345678901");
  expect(await reading).toBe("");
});

it("keeps the uploader and plain description lines, not messages or credits", async () => {
  bilibili();
  expect(await videoIntro(document, bili)).toBe("实验\n研究所\n简介一\n简介二");
});

it("rejects stale Bilibili player, part, page state and heading", async () => {
  const { manifest, state } = bilibili();
  manifest.p = 1;
  expect(await videoIntro(document, bili)).toBe("");
  manifest.p = 2;
  state.p = 1;
  expect(await videoIntro(document, bili)).toBe("");
  state.p = 2;
  state.videoData.bvid = "BV1234567890";
  expect(await videoIntro(document, bili)).toBe("");
  state.videoData.bvid = bili.id;
  state.videoData.title = "下一集";
  expect(await videoIntro(document, bili)).toBe("");
});

it("counts separators in the limit and does not split a surrogate pair", async () => {
  bilibili();
  const prefix = `实验\n研究所\n${"长".repeat(1492)}`;
  document.querySelector(".desc-info-text")?.replaceChildren(`${prefix.slice(7)}𠮷结尾`);
  expect(await videoIntro(document, bili)).toBe(prefix);
});
