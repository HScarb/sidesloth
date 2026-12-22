// The entry of the packaged captions script. It runs once in the page's own
// world, because only there are the players reachable, and leaves nothing behind.
import { readBilibili } from "./bilibili";
import { matchVideo, videoKey } from "./match";
import { type CaptionsResult, failed, type VideoRef } from "./types";
import { type Player, readYouTube } from "./youtube";

/** Reading a page is given up after 15 seconds; answer before that. */
const LIMIT_MS = 14_000;

type BilibiliWindow = { player?: { getManifest?(): object | null } };

const requests = () => performance.getEntriesByType("resource").map((entry) => entry.name);

function readSite(video: VideoRef): Promise<CaptionsResult> {
  if (video.site === "youtube")
    return readYouTube(
      {
        players: () => [...document.querySelectorAll<HTMLElement & Player>(".html5-video-player")],
        requests,
        fetch: (url, init) => fetch(url, init),
        storage: localStorage,
      },
      video.id,
    );
  return readBilibili(
    {
      manifest: () => (window as BilibiliWindow).player?.getManifest?.(),
      requests,
      fetch: (url, init) => fetch(url, init),
      title: () => document.querySelector("h1")?.textContent?.trim() || document.title,
    },
    video,
  );
}

export async function readCaptions(): Promise<CaptionsResult> {
  const video = matchVideo(location.href);
  if (!video) return failed("changed");
  const limit = new Promise<CaptionsResult>((resolve) =>
    setTimeout(() => resolve(failed("unavailable")), LIMIT_MS),
  );
  const result = await Promise.race([readSite(video).catch(() => failed("unavailable")), limit]);
  const now = matchVideo(location.href);
  return now && videoKey(now) === videoKey(video) ? result : failed("changed");
}
