// Reads the captions of the Bilibili video that is playing by sending the
// player's own signed request once more, with the reader's login. Nothing
// unsigned is ever sent: the site's older interfaces often answer with another
// video's captions while echoing the right ids.
import { download, type Fetch, parseUrl, poll, toCue } from "./site";
import { type CaptionsResult, type Cue, failed, type VideoRef } from "./types";

type Track = { lan?: string; ai_type?: number; subtitle_url?: string };
type Manifest = { bvid?: string; aid?: number; cid?: number; p?: number };
type PlayerInfo = {
  code?: number;
  data?: { need_login_subtitle?: boolean; subtitle?: { subtitles?: Track[] } };
};
export type BilibiliPage = {
  /** The player's own account of what it plays; null while it is starting. */
  manifest(): Manifest | null | undefined;
  requests(): readonly string[];
  fetch: Fetch;
};

const READY_MS = 5000;

const isAutomatic = (track: Track) => track.lan?.startsWith("ai-") ?? false;

/** Uploaded captions first, then automatic ones in the spoken language, then a translation. */
export function pickTrack(tracks: readonly Track[]): Track | undefined {
  return (
    tracks.find((track) => !isAutomatic(track)) ??
    tracks.find((track) => track.ai_type === 0) ??
    tracks[0]
  );
}

function captionUrl(address = ""): string | null {
  const url = parseUrl(address, "https://www.bilibili.com");
  if (!url) return null;
  url.protocol = "https:";
  return url.hostname.endsWith(".hdslb.com") ? url.href : null;
}

function parseBody(text: string): Cue[] {
  const { body } = JSON.parse(text) as {
    body?: { from?: number; to?: number; content?: string }[];
  };
  return (body ?? []).flatMap(({ from = 0, to = 0, content = "" }) => toCue(from, to, content));
}

/** The address names the next part before the player has moved to it, so both must agree. */
function findRequest(page: BilibiliPage, { id, part }: VideoRef) {
  const { bvid, aid, cid, p = 1 } = page.manifest() ?? {};
  if (!aid || !cid || p !== part || (id !== bvid && id !== `av${aid}`)) return;
  const address = page.requests().findLast((request) => {
    const url = parseUrl(request);
    return (
      url?.origin === "https://api.bilibili.com" &&
      url.pathname === "/x/player/wbi/v2" &&
      url.searchParams.has("w_rid") &&
      url.searchParams.get("cid") === String(cid)
    );
  });
  return address ? { address, name: `${aid}${cid}` } : undefined;
}

export async function readBilibili(page: BilibiliPage, video: VideoRef): Promise<CaptionsResult> {
  const request = await poll(() => findRequest(page, video), READY_MS);
  const list = request && (await download(page.fetch, request.address, { credentials: "include" }));
  if (!list) return failed("unavailable");
  const { code, data } = JSON.parse(list) as PlayerInfo;
  if (code !== 0 || !data) return failed("unavailable");
  const track = pickTrack(data.subtitle?.subtitles ?? []);
  if (!track) return failed(data.need_login_subtitle ? "login-required" : "no-captions");
  const address = captionUrl(track.subtitle_url);
  // Only automatic captions in the spoken language name their video.
  const isNamed = isAutomatic(track) && track.ai_type === 0;
  if (!address || (isNamed && !address.includes(request.name))) return failed("unavailable");
  const body = await download(page.fetch, address, { credentials: "omit" });
  const cues = body ? parseBody(body) : null;
  if (!cues) return failed("unavailable");
  if (!cues.length) return failed("no-captions");
  const lang = track.lan?.replace(/^ai-/, "") ?? null;
  // The page's own title lags a second or more behind a switch, so none is given.
  return { ok: true, captions: { title: "", lang, cues, isPrivate: false } };
}
