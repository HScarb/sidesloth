// Register only the sites the reader enabled. An update or a restart can
// drop registrations, so the background calls this again each time.
import { browser } from "wxt/browser";
import { loadVideoSettings } from "./storage";

const SITES = [
  // YouTube and X can navigate to a video without loading a new document.
  { site: "youtube", match: "https://www.youtube.com/*", script: "video-box.js" },
  { site: "bilibili", match: "https://www.bilibili.com/video/*", script: "video-box.js" },
  { site: "x", match: "https://x.com/*", script: "x-video.js" },
] as const;

async function sync() {
  const settings = await loadVideoSettings();
  const present = new Set(
    (await browser.scripting.getRegisteredContentScripts()).map((script) => script.id),
  );
  for (const { site, match, script } of SITES) {
    const id = `video-${site}`;
    if (settings[site] && !present.has(id)) {
      await browser.scripting.registerContentScripts([
        { id, js: [script], matches: [match], runAt: "document_idle", allFrames: false },
      ]);
    } else if (!settings[site] && present.has(id)) {
      await browser.scripting.unregisterContentScripts({ ids: [id] });
    }
  }
}

let queue: Promise<void> = Promise.resolve();
export function syncVideoScripts(): Promise<void> {
  queue = queue.then(sync, sync);
  return queue;
}
