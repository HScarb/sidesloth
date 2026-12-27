import { matchVideo, videoKey } from "@sidesloth/adapters";
import { videoIntro } from "@sidesloth/adapters/intro";
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";

// The player and page metadata used to reject stale introductions live in MAIN.
export default defineUnlistedScript({
  globalName: false,
  main: async () => {
    const video = matchVideo(location.href);
    if (!video) return null;
    const key = videoKey(video);
    const text = await videoIntro(document, video);
    const now = matchVideo(location.href);
    return now && videoKey(now) === key ? { key, text } : null;
  },
});
