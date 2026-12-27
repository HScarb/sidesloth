import { matchVideo, videoKey } from "@sidesloth/adapters";
import { splitChapters, splitVideo } from "@sidesloth/core/video";
import { browser } from "wxt/browser";
import * as z from "zod/mini";
import { PAGE_TIMEOUT_MS } from "../platform/port-listener";
import { readSummaryVersion } from "./storage";

export const videoInboxKey = (windowId: number) => `panel:video:${windowId}`;

const id = z.string().check(z.minLength(1), z.maxLength(256));
const index = z.int().check(z.nonnegative());
export const videoSelectionSchema = z.object({
  key: id,
  revision: id,
  chapterIndex: z.optional(index),
});
export const videoHandoffSchema = z.object({
  ...videoSelectionSchema.shape,
  at: index,
  tabId: index,
  documentId: id,
});
export type VideoHandoff = z.infer<typeof videoHandoffSchema>;
export const parseVideoHandoff = (value: unknown) => videoHandoffSchema.safeParse(value).data;

/** Age matters on inbox delivery only. Recheck the original source even when sending much later. */
export async function resolveVideoHandoff(
  ref: VideoHandoff,
  windowId: number,
): Promise<{ text: string; start?: number | undefined; origin: string } | undefined> {
  const { tabId, key, revision, chapterIndex } = ref;
  try {
    const tab = await browser.tabs.get(tabId);
    const video = matchVideo(tab.url ?? "");
    if (tab.id !== tabId || tab.windowId !== windowId || !video || videoKey(video) !== key) return;
    // A tab URL can lag a same-document navigation. A top-frame probe checks the live
    // location and permission together, without reading captions or requesting access.
    const probe = browser.scripting.executeScript({
      target: { tabId, documentIds: [ref.documentId] },
      func: () => location.href,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<[]>((resolve) => {
      timer = setTimeout(() => resolve([]), PAGE_TIMEOUT_MS);
    });
    const [main] = await Promise.race([probe, timeout]).finally(() => clearTimeout(timer));
    if (main?.frameId !== 0 || main.documentId !== ref.documentId || !main.result) return;
    const now = matchVideo(main.result);
    if (!now || videoKey(now) !== key) return;
    const saved = await readSummaryVersion(key, revision);
    if (!saved) return;
    const { summary, chapters } = splitVideo(saved.text);
    let text = summary;
    let start: number | undefined;
    if (chapterIndex !== undefined) {
      const chapter = splitChapters(chapters)[chapterIndex];
      if (chapter?.start === undefined) return;
      start = chapter.start;
      text = chapter.text.replace(/^#+\s+/, "").replace(/[ \t]*\[[\d:]+\]\(time:\d+\)/, "");
    }
    // The box shows link labels, not their destinations.
    text = text.replace(/\[([^[\]\n]*)\]\([^)\n]*\)/g, "$1").trim();
    if (text && text.length <= 12_000) return { text, start, origin: new URL(main.result).origin };
  } catch {
    // Closed tab, revoked permission, or unreadable storage: never substitute another source.
  }
}
