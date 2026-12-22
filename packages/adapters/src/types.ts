export type VideoSite = "youtube" | "bilibili";
/** One playable video; part is 1 except for Bilibili videos with several parts. */
export type VideoRef = { site: VideoSite; id: string; part: number };

/** Times are seconds from the start of the video. */
export type Cue = { start: number; end: number; text: string };
export type Captions = {
  /** Empty when the site's answer does not name the video. */
  title: string;
  lang: string | null;
  cues: Cue[];
  /** The owner shared this video only with chosen accounts. */
  isPrivate: boolean;
};

export type CaptionsFailure =
  | "no-captions"
  /** Bilibili lists its captions only to signed-in users. */
  | "login-required"
  /** YouTube is playing an ad; its player answers for the ad until that ends. */
  | "ad"
  /** The page now plays another video. */
  | "changed"
  /** The site answered in a way we do not trust or understand, or not in time. */
  | "unavailable";
export type CaptionsResult =
  { ok: true; captions: Captions } | { ok: false; reason: CaptionsFailure };

export const failed = (reason: CaptionsFailure): CaptionsResult => ({ ok: false, reason });
