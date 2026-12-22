// Reads the captions of the YouTube video that is playing, with what its
// player already holds. A track's address answers with an empty body unless it
// carries the proof-of-origin token (pot) the player got for this video. The
// player keeps it with its audio track, usually about four seconds after a
// cold open; its own caption request carries it too.
import { download, type Fetch, parseUrl, poll, toCue } from "./site";
import { type CaptionsResult, type Cue, failed } from "./types";

type Track = { baseUrl?: string; languageCode?: string; kind?: string };
type PlayerResponse = {
  videoDetails?: { videoId?: string; title?: string; isPrivate?: boolean; isLive?: boolean };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: Track[];
      audioTracks?: { defaultCaptionTrackIndex?: number }[];
      defaultAudioTrackIndex?: number;
    };
  };
};
export type Player = {
  id: string;
  classList: { contains(name: string): boolean };
  getPlayerResponse?(): PlayerResponse | null | undefined;
  getAudioTrack?(): { captionTracks?: { url?: string }[] } | null | undefined;
  getOption?(module: "captions", option: "track"): Track | null | undefined;
  isSubtitlesOn?(): boolean;
  toggleSubtitles?(): void;
};
export type YouTubePage = {
  players(): readonly Player[];
  /** Addresses of requests the page has made so far. */
  requests(): readonly string[];
  fetch: Fetch;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
};

const PLAYER_AND_TOKEN_MS = 10_000;
const TOGGLE_MS = 3000;
const OFF_MS = 200;
/** Whether the reader last had captions on; YouTube applies it to the next videos. */
const STICKY = "yt-player-sticky-caption";

const isAdShowing = (player: Player) =>
  player.id === "movie_player" && player.classList.contains("ad-showing");

/** What the reader chose in the player, then the site's default, then written over automatic ones. */
export function pickTrack(
  tracks: readonly Track[],
  chosen?: Track | null,
  fallback?: number,
): Track | undefined {
  const same = (track: Track) =>
    track.languageCode === chosen?.languageCode && (track.kind || "") === (chosen?.kind || "");
  return (
    tracks.find(same) ??
    tracks[fallback ?? -1] ??
    tracks.find((track) => track.kind !== "asr") ??
    tracks[0]
  );
}

export function parseEvents(body: string): Cue[] {
  const { events } = JSON.parse(body) as {
    events?: { tStartMs?: number; dDurationMs?: number; segs?: { utf8?: string }[] }[];
  };
  // Automatic captions mix in layout events: no segments, or a lone line break.
  return (events ?? []).flatMap(({ tStartMs = 0, dDurationMs = 0, segs = [] }) =>
    toCue(
      tStartMs / 1000,
      (tStartMs + dDurationMs) / 1000,
      segs.map((seg) => seg.utf8 ?? "").join(""),
    ),
  );
}

function captionUrl(address: string): URL | null {
  const url = parseUrl(address, "https://www.youtube.com");
  return url?.origin === "https://www.youtube.com" && url.pathname === "/api/timedtext"
    ? url
    : null;
}

function findToken(page: YouTubePage, player: Player, id: string): URLSearchParams | undefined {
  const held = player.getAudioTrack?.()?.captionTracks?.map((track) => track.url ?? "") ?? [];
  for (const address of [...held, ...page.requests()]) {
    const params = captionUrl(address)?.searchParams;
    if (params?.get("v") === id && params.get("pot")) return params;
  }
}

/** Last resort: switches captions once so the player asks for them, then puts everything back. */
async function requestToken(page: YouTubePage, player: Player, id: string) {
  const before = player.isSubtitlesOn?.();
  if (before === undefined || !player.toggleSubtitles) return;
  const sticky = page.storage.getItem(STICKY);
  try {
    player.toggleSubtitles();
    if (before) {
      await new Promise((resolve) => setTimeout(resolve, OFF_MS));
      player.toggleSubtitles();
    }
    return await poll(() => findToken(page, player, id), TOGGLE_MS);
  } finally {
    if (player.isSubtitlesOn?.() !== before) player.toggleSubtitles();
    if (sticky === null) page.storage.removeItem(STICKY);
    else page.storage.setItem(STICKY, sticky);
  }
}

export async function readYouTube(page: YouTubePage, id: string): Promise<CaptionsResult> {
  const end = Date.now() + PLAYER_AND_TOKEN_MS;
  // The first player on the page may be a preview left over from the home
  // page, and after moving to another video the right one catches up late.
  const found = await poll(() => {
    const players = page.players();
    if (players.some(isAdShowing)) return "ad" as const;
    return players.find((p) => p.getPlayerResponse?.()?.videoDetails?.videoId === id);
  }, PLAYER_AND_TOKEN_MS);
  if (found === "ad") return failed("ad");
  const response = found?.getPlayerResponse?.();
  if (!found || !response) return failed("unavailable");

  const list = response.captions?.playerCaptionsTracklistRenderer;
  const track = pickTrack(
    list?.captionTracks ?? [],
    found.getOption?.("captions", "track"),
    list?.audioTracks?.[list.defaultAudioTrackIndex ?? 0]?.defaultCaptionTrackIndex,
  );
  if (!track || response.videoDetails?.isLive) return failed("no-captions");
  const url = captionUrl(track.baseUrl ?? "");
  if (!url) return failed("unavailable");

  const token = await poll(
    () => (isAdShowing(found) ? ("ad" as const) : findToken(page, found, id)),
    end - Date.now(),
  );
  if (token === "ad") return failed("ad");
  const params = token ?? (await requestToken(page, found, id));
  if (!params) return failed("unavailable");
  for (const name of ["pot", "potc"]) {
    const value = params.get(name);
    if (value) url.searchParams.set(name, value);
  }
  url.searchParams.set("c", "WEB");
  url.searchParams.set("fmt", "json3");
  const body = await download(page.fetch, url.href);
  const cues = body ? parseEvents(body) : null;
  if (!cues) return failed("unavailable");
  if (!cues.length) return failed("no-captions");
  const { title = "", isPrivate = false } = response.videoDetails ?? {};
  return { ok: true, captions: { title, lang: track.languageCode ?? null, cues, isPrivate } };
}
