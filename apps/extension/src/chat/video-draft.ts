import { matchVideo, videoKey } from "@sidesloth/adapters";
import { browser } from "wxt/browser";
import type { TargetTab } from "../platform/page-access";
import {
  parseVideoHandoff,
  resolveVideoHandoff,
  type VideoHandoff,
  videoInboxKey,
} from "../video/handoff";
import type { ChatState } from "./types";

export type VideoDraft = { ref: VideoHandoff; text: string; start?: number | undefined };

export function sameVideo(draft: VideoDraft, tab: TargetTab | null) {
  const video = matchVideo(tab?.url ?? "");
  return !!video && tab?.tabId === draft.ref.tabId && videoKey(video) === draft.ref.key;
}

/** Delivery and accepting the offer are separate: only the view knows about unsent text. */
export function createVideoDraft(update: (fields: Partial<ChatState>) => void) {
  let received = 0;
  let offer: VideoDraft | undefined;
  let current: VideoDraft | undefined;

  function propose(next?: VideoDraft) {
    offer = next;
    update({ videoOffer: next });
  }

  function attach(next?: VideoDraft) {
    current = next;
    update({ video: next });
  }

  async function receive(value: unknown, windowId: number, signal: AbortSignal) {
    if (value == null || signal.aborted) return;
    // An ordinary tab displaying sidepanel.html can share this window with the native
    // panel. It must not consume the pending reference before the panel has loaded.
    if ((await browser.tabs.getCurrent().catch(() => true)) || signal.aborted) return;
    const ref = parseVideoHandoff(value);
    if (ref && ref.at <= received) return;
    const age = ref ? Date.now() - ref.at : -1;
    void browser.storage.session.remove(videoInboxKey(windowId)).catch(() => undefined);
    propose();
    if (!ref || age < 0 || age > 60_000) return update({ error: "video-changed" });
    received = ref.at;
    const result = await resolveVideoHandoff(ref, windowId);
    if (signal.aborted || received !== ref.at) return;
    if (!result) return update({ error: "video-changed" });
    propose({ ref, text: result.text, start: result.start });
  }

  return { receive, attach, dismiss: () => propose(), current: () => current, offer: () => offer };
}
