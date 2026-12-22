import type { VideoRef } from "./types";

/** The video a page address plays, or null for every other page. */
export function matchVideo(address: string): VideoRef | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.hostname === "www.youtube.com" && url.pathname === "/watch") {
    const id = url.searchParams.get("v") ?? "";
    return /^[\w-]{11}$/.test(id) ? { site: "youtube", id, part: 1 } : null;
  }
  if (url.hostname === "www.bilibili.com") {
    const id = /^\/video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/.exec(url.pathname)?.[1];
    const part = Number(url.searchParams.get("p") ?? 1);
    return id
      ? { site: "bilibili", id, part: Number.isInteger(part) && part > 0 ? part : 1 }
      : null;
  }
  return null;
}

/** The video element the reader watches, never a preview. */
export const PLAYING_VIDEO = "#movie_player video, #bilibili-player video";

export const videoKey = ({ site, id, part }: VideoRef) => `${site}:${id}:${part}`;
