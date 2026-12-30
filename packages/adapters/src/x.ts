import { yieldToPage } from "@sidesloth/perception/yield";
import type { Cue } from "./types";

export type XVideo = { postId: string; mediaId: string; author: string; url: string };
export type XSnapshot = XVideo & { duration: number; lang: string; cues: Cue[] };

const POST = /^https:\/\/x\.com\/(\w{1,15})\/status\/(\d{1,20})\/?(?:[?#]|$)/;
const POSTER = /^https:\/\/pbs\.twimg\.com\/amplify_video_thumb\/(\d{1,20})\/[^/?#]/;
const MAX_CUES = 10_000;
const MAX_CHARS = 200_000;
const MAX_BYTES = 2 * 1024 * 1024;

/** Page eligibility only. Even on a detail page the player might belong to a reply. */
export function xRoute(url: string): "home" | string | null {
  return /^https:\/\/x\.com\/home\/?(?:[?#]|$)/.test(url) ? "home" : (POST.exec(url)?.[2] ?? null);
}

const media = (node: Element) => POSTER.exec(node.getAttribute("poster") ?? "")?.[1];

export function xVideo(video: HTMLVideoElement): XVideo | null {
  const mediaId = media(video);
  const article = video.closest("article");
  if (!mediaId || !article) return null;
  let source: XVideo | null = null;
  for (const node of article.querySelectorAll('a[href*="/status/"],video[poster]')) {
    if (node === video || node.closest("article") !== article) continue;
    if (node.localName === "video") {
      if (media(node) === mediaId) return null;
      continue;
    }
    const href = node.getAttribute("href") ?? "";
    const match = POST.exec(href.startsWith("/") ? `https://x.com${href}` : href);
    if (!match?.[1] || !match[2]) continue;
    const [, author, postId] = match;
    const url = `https://x.com/${author}/status/${postId}`;
    if (source && source.url !== url) return null;
    source = { author, postId, mediaId, url };
  }
  return source;
}

/** Check the cleaned snapshot again after transport. Coverage is a heuristic, not proof. */
export function isCompleteXTrack(snapshot: XSnapshot): boolean {
  const { duration, cues, lang, postId, mediaId, author, url } = snapshot;
  if (
    !/^\d{1,20}$/.test(mediaId) ||
    !/^\w{1,15}$/.test(author) ||
    !/^\d{1,20}$/.test(postId) ||
    url !== `https://x.com/${author}/status/${postId}` ||
    !/^[a-zA-Z0-9-]{1,35}$/.test(lang) ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !cues.length ||
    cues.length > MAX_CUES
  )
    return false;
  let previous = 0;
  let chars = 0;
  let last = 0;
  for (const { start, end, text } of cues) {
    chars += text.length;
    if (
      !(start >= previous && start < end && end <= duration + 1) ||
      chars > MAX_CHARS ||
      !text.trim()
    )
      return false;
    previous = start;
    last = end;
  }
  const margin = Math.min(15, duration / 10);
  return (cues[0]?.start ?? Infinity) <= margin && last >= duration - margin;
}

// Bound the whole raw track before asking the browser to parse even the first cue.
async function clean(list: TextTrackCueList, signal: AbortSignal): Promise<Cue[] | null> {
  const raw: string[] = [];
  const encoder = new TextEncoder();
  let bytes = 0;
  let slice = performance.now();
  const count = list.length;
  for (let i = 0; i < count; i++) {
    const { text } = list[i] as VTTCue;
    if (text.length > MAX_BYTES - bytes) return null;
    bytes += encoder.encode(text).length;
    if (bytes > MAX_BYTES) return null;
    raw.push(text);
    if (performance.now() - slice >= 4) {
      await yieldToPage();
      if (signal.aborted) return null;
      slice = performance.now();
    }
  }

  let chars = 0;
  const cues: Cue[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (performance.now() - slice >= 4) {
      await yieldToPage();
      if (signal.aborted) return null;
      slice = performance.now();
    }
    // The cue list is live. Never parse text that changed after the byte check.
    const cue = list[i] as VTTCue;
    if (cue.text !== raw[i]) return null;
    const { startTime: start, endTime: end } = cue;
    const text = cue.getCueAsHTML().textContent.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const key = `${start}:${end}:${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    chars += text.length;
    if (chars > MAX_CHARS) return null;
    cues.push({ start, end, text });
  }
  return cues.sort((a, b) => a.start - b.start);
}

/** Observe the chosen track without changing playback, CC, or the track mode. */
export async function readXTrack(
  video: HTMLVideoElement,
  track: TextTrack,
  signal: AbortSignal,
): Promise<XSnapshot | null> {
  const source = xVideo(video);
  if (!source || signal.aborted || (track.kind !== "captions" && track.kind !== "subtitles"))
    return null;
  const lang = track.language || "und";
  const current = () => {
    const now = xVideo(video);
    return (
      video.isConnected &&
      now?.url === source.url &&
      now.mediaId === source.mediaId &&
      Array.from(video.textTracks).includes(track) &&
      (track.language || "und") === lang
    );
  };
  const boundary = () => {
    const list = track.cues;
    return list?.length && Number.isFinite(video.duration)
      ? `${video.duration}:${list.length}:${list[0]?.startTime}:${list[list.length - 1]?.endTime}`
      : null;
  };
  return new Promise((resolve) => {
    const watch = new AbortController();
    const options = { signal: watch.signal };
    const stop = () => finish(null);
    const finish = (value: XSnapshot | null) => {
      watch.abort();
      clearTimeout(deadline);
      clearTimeout(recheck);
      clearTimeout(lastCheck);
      clearTimeout(confirm);
      resolve(value);
    };
    let confirm: ReturnType<typeof setTimeout> | undefined;
    let pending: string | null = null;
    const check = () => {
      if (!current() || (track.cues?.length ?? 0) > MAX_CUES) return stop();
      const before = boundary();
      if (before === pending) return;
      pending = before;
      clearTimeout(confirm);
      if (!before) return;
      confirm = setTimeout(async () => {
        try {
          if (!current()) return stop();
          const list = track.cues;
          if (!list || before !== boundary()) return;
          const cues = await clean(list, watch.signal);
          if (!cues || !current()) return stop();
          const snapshot = { ...source, duration: video.duration, lang, cues };
          if (before === boundary() && isCompleteXTrack(snapshot)) finish(snapshot);
        } catch {
          stop();
        } finally {
          if (pending === before) pending = null;
        }
      }, 150);
    };
    // Adding inactive cues need not fire cuechange. Leave time for a second sample.
    const recheck = setTimeout(check, 350);
    const lastCheck = setTimeout(check, 4750);
    const deadline = setTimeout(stop, 5000);
    signal.addEventListener("abort", stop, options);
    video.addEventListener("loadedmetadata", check, options);
    video.addEventListener("load", check, { ...options, capture: true });
    video.textTracks.addEventListener("change", check, options);
    video.textTracks.addEventListener("removetrack", check, options);
    track.addEventListener("cuechange", check, options);
    check();
  });
}
