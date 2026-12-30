import { isCompleteXTrack, toVideoDoc, xRoute } from "@sidesloth/adapters";
import { captionsResultSchema } from "@sidesloth/adapters/schema";
import { browser } from "wxt/browser";
import * as z from "zod/mini";
import { withDeadline } from "../platform/page-access";
import { DIRECT_X_FEED } from "./protocol";
import { loadVideoSettings } from "./storage";

const id = z.string().check(z.regex(/^\d{1,20}$/));
export const xStartSchema = z.strictObject({
  type: z.literal("start-x"),
  selectionId: z.uuidv4(),
  postId: id,
  mediaId: id,
  mode: z.enum(["user", "fresh"]),
});

const snapshotSchema = z.strictObject({
  postId: id,
  mediaId: id,
  author: z.string().check(z.regex(/^[a-zA-Z0-9_]{1,15}$/)),
  url: z.string(),
  duration: z.number(),
  lang: z.string().check(z.regex(/^[a-zA-Z0-9-]{1,35}$/)),
  // Bound work before parsing individual cues through the shared caption schema.
  cues: z.custom<unknown[]>((value) => Array.isArray(value) && value.length <= 10_000),
});

export async function takeX(
  request: z.infer<typeof xStartSchema>,
  tabId: number,
  documentId: string,
  route: string,
  signal: AbortSignal,
) {
  const { postId, mediaId, selectionId } = request;
  if (route === "home" ? !DIRECT_X_FEED : route !== postId) return;

  // The tab URL alone may lag a same-document navigation. Check live access
  // without depending on the player still being mounted after the claim.
  const current = () =>
    withDeadline(async (deadline) => {
      const [tab, granted, settings] = await Promise.all([
        browser.tabs.get(tabId),
        browser.permissions.contains({ origins: ["https://x.com/*"] }),
        loadVideoSettings(),
      ]);
      if (!granted || !settings.x || tab.pendingUrl || xRoute(tab.url ?? "") !== route)
        return false;
      deadline.throwIfAborted();
      const [main] = await browser.scripting.executeScript({
        target: { tabId, documentIds: [documentId] },
        func: () => location.href,
      });
      return (
        main?.frameId === 0 && main.documentId === documentId && xRoute(main.result ?? "") === route
      );
    }, signal).catch(() => false);

  if (!(await current()) || signal.aborted) return;
  const raw: unknown = await withDeadline(
    () => browser.tabs.sendMessage(tabId, { type: "take-x", selectionId }, { documentId }),
    signal,
  ).catch(() => null);
  if (signal.aborted) return;
  const data = snapshotSchema.safeParse(raw).data;
  if (!data || data.postId !== postId || data.mediaId !== mediaId) return;
  const url = `https://x.com/${data.author}/status/${postId}`;
  if (data.url !== url) return;
  const parsed = captionsResultSchema.safeParse({
    ok: true,
    captions: { title: "X 视频", lang: data.lang, cues: data.cues, isPrivate: false },
  }).data;
  if (!parsed?.ok || !isCompleteXTrack({ ...data, cues: parsed.captions.cues })) return;
  const doc = toVideoDoc(parsed.captions, url);
  if (doc.truncated) return;
  const bytes = new TextEncoder().encode(JSON.stringify(parsed.captions.cues));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
  return { key: `x:${postId}:${mediaId}:${data.lang}:${hash}`, doc, current };
}
