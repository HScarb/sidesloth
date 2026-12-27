import { textBlocks } from "@sidesloth/perception/text";
import type { BilibiliPage } from "./bilibili";
import { matchVideo, videoKey } from "./match";
import type { VideoRef } from "./types";

type WatchPlayer = Element & {
  getPlayerResponse?(): { videoDetails?: { videoId?: string; title?: string } } | null;
};
type BilibiliWindow = Window & {
  player?: { getManifest?: BilibiliPage["manifest"] };
  __INITIAL_STATE__?: {
    p?: number;
    cid?: number;
    videoData?: { bvid?: string; aid?: number; title?: string };
  };
};

// A player can switch before the page below it does. Require the rendered
// heading to agree with a title that belongs to the requested video.
function introduction(doc: Document, video: VideoRef) {
  const current = matchVideo(doc.URL);
  if (!current || videoKey(current) !== videoKey(video)) return;
  if (video.site === "youtube") {
    const watch = doc.querySelector("ytd-watch-flexy");
    const player = watch?.querySelector<WatchPlayer>("#movie_player");
    const details = player?.getPlayerResponse?.()?.videoDetails;
    const meta = watch?.querySelector("#below ytd-watch-metadata");
    if (!meta || details?.videoId !== video.id || !details.title) return;
    return {
      title: details.title,
      heading: meta.querySelector("#title h1"),
      author: meta.querySelector("#channel-name a"),
      description: meta.querySelector("#description-inline-expander"),
    };
  }
  const page = doc.defaultView as BilibiliWindow | null;
  const playing = page?.player?.getManifest?.();
  const state = page?.__INITIAL_STATE__;
  const data = state?.videoData;
  if (
    !playing?.cid ||
    (playing.p ?? 1) !== video.part ||
    state?.p !== video.part ||
    (state.cid !== undefined && state.cid !== playing.cid) ||
    !data?.title ||
    (video.id.startsWith("BV")
      ? playing.bvid !== video.id || data.bvid !== video.id
      : `av${playing.aid}` !== video.id || data.aid !== playing.aid)
  )
    return;
  return {
    title: data.title,
    heading: doc.querySelector("h1.video-title"),
    author: doc.querySelector(".up-detail a.up-name"),
    description: doc.querySelector("#v_desc .basic-desc-info .desc-info-text"),
  };
}

const EXCLUDED =
  'form, [contenteditable], [role="textbox"], [role="button"], [hidden], [aria-hidden="true"], #expand, #collapse';

async function paragraphs(root: Element | null) {
  if (!root) return [];
  const blocks = await textBlocks(root, { skip: EXCLUDED, maxChars: 3000, preserveLines: true });
  return blocks.map((block) => block.plain);
}

export async function videoIntro(doc: Document, video: VideoRef): Promise<string> {
  try {
    const source = introduction(doc, video);
    if (!source?.heading) return "";
    const [heading, author, description] = await Promise.all([
      paragraphs(source.heading),
      paragraphs(source.author),
      paragraphs(source.description),
    ]);
    const now = introduction(doc, video);
    if (
      !now ||
      now.heading !== source.heading ||
      now.author !== source.author ||
      now.description !== source.description ||
      !heading.length ||
      now.title !== source.title ||
      heading.join(" ") !== source.title.replace(/\s+/g, " ").trim()
    )
      return "";
    return [...new Set([...heading, ...author, ...description])]
      .join("\n")
      .slice(0, 1500)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd();
  } catch {
    // Site-owned getters and DOM can disappear in the middle of navigation.
    return "";
  }
}
