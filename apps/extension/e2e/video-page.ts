// A stand-in for a YouTube watch page: only the parts the captions script and
// the box rely on, in the shapes recorded on 2026-12-22. All text is made up.
import type { BrowserContext, Page } from "@playwright/test";

export const VIDEO_A = "https://www.youtube.com/watch?v=aaaaaaaaaaa";
export const VIDEO_SILENT = "https://www.youtube.com/watch?v=sssssssssss";
export const VIDEO_B = "https://www.youtube.com/watch?v=bbbbbbbbbbb";

export const html = `<!doctype html><title>Video</title>
<style>
  html { background: #fff; font-size: 10px } html.night { background: #0f0f0f }
  /* The site resets every div, which beats a plain :host rule. */
  div { margin: 0; padding: 0; border: 0; background: transparent }
  body { margin: 0 } #columns { display: flex } #primary { flex: 1 } #secondary { width: 400px }
</style>
<div id="top"></div>
<ytd-watch-flexy><div id="columns">
  <div id="primary">
    <div id="movie_player" class="html5-video-player"><video></video></div>
    <div id="below"><ytd-watch-metadata>
      <div id="title"><h1>Cold rooms</h1></div>
      <div id="channel-name"><a>Lin's workshop</a></div><button>Subscribed</button>
      <div id="description-inline-expander">About this video: frame insulation.</div>
    </ytd-watch-metadata><div id="comments">Unrelated comment</div><div id="related"></div></div>
  </div>
  <div id="secondary"><div id="list">Up next</div></div>
</div></ytd-watch-flexy>
<script>
  const player = document.getElementById("movie_player");
  const id = () => new URL(location.href).searchParams.get("v");
  const caption = (v) => "https://www.youtube.com/api/timedtext?v=" + v + "&lang=en";
  window.isPrivate = false; window.keys = [];
  Object.assign(player, {
    getPlayerResponse: () => ({
      videoDetails: { videoId: id(), title: "Cold rooms", isPrivate: window.isPrivate },
      captions: { playerCaptionsTracklistRenderer: {
        captionTracks: id().startsWith("s") ? [] : [{ baseUrl: caption(id()), languageCode: "en", kind: "asr" }] } },
    }),
    getAudioTrack: () => ({ captionTracks: [{ url: caption(id()) + "&pot=made-up&potc=1" }] }),
  });
  document.addEventListener("keydown", (event) => window.keys.push(event.key));
  // Like the site, the side column goes away a moment after the window got narrow.
  addEventListener("resize", () => setTimeout(() => {
    document.getElementById("secondary").style.display = innerWidth <= 900 ? "none" : "";
  }, 100));
  window.open_video = (url) => history.pushState(null, "", url);
</script>`;

const events = Array.from({ length: 12 }, (_, i) => ({
  tStartMs: i * 20_000,
  dDurationMs: 20_000,
  segs: [{ utf8: `Sentence ${i + 1} about cold rooms.` }],
}));

/** Serves the page and its captions; everything else on the site stays unexpected. */
export async function serveVideos(context: BrowserContext) {
  const state = { refuse: false };
  await context.route("https://www.youtube.com/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/watch" || url.pathname === "/")
      return route.fulfill({ contentType: "text/html", body: html });
    if (state.refuse) return route.fulfill({ status: 403 });
    if (url.pathname === "/api/timedtext" && url.searchParams.get("pot") === "made-up")
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ events }) });
    await route.fallback();
  });
  return state;
}

export const ANSWER = [
  "Most cold comes from leaks.\n\n- **Leaks**: seal them first.\n\n",
  "### Where it leaks [1]\n- **Frames**: the corners [2]\n\n### What to fix [4]\n- **Doors**: a strip [5]",
] as const;

export const box = (page: Page) => page.locator("[data-sidesloth-video]");
