// The box's script is registered at run time, only for the two video sites
// and only while the reader keeps the box there; the manifest declares no
// content scripts. An update or a restart can drop registrations, so the
// background calls this again each time.
import { browser } from "wxt/browser";
import { loadVideoSettings } from "./storage";

const SITES = {
  // YouTube moves from any page to a video without loading a new document.
  youtube: "https://www.youtube.com/*",
  bilibili: "https://www.bilibili.com/video/*",
} as const;
const idOf = (site: string) => `video-${site}`;

async function sync() {
  const settings = await loadVideoSettings();
  const present = new Set(
    (await browser.scripting.getRegisteredContentScripts()).map((script) => script.id),
  );
  for (const site of ["youtube", "bilibili"] as const) {
    const id = idOf(site);
    if (settings[site] && !present.has(id)) {
      await browser.scripting.registerContentScripts([
        { id, js: ["video-box.js"], matches: [SITES[site]], runAt: "document_idle" },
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
