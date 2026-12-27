import { matchVideo, videoKey } from "@sidesloth/adapters";
import { browser } from "wxt/browser";
import * as z from "zod/mini";
import { withDeadline } from "./page-access";

const introduction = z.object({ key: z.string(), text: z.string().check(z.maxLength(1500)) });

/** Empty text is fine. A changed video or lost access to the caption document is not. */
export async function readVideoIntro(
  tabId: number,
  documentId: string,
  url: string,
  signal: AbortSignal,
): Promise<string | null> {
  const video = matchVideo(url);
  if (!video) return null;
  try {
    const [main] = await withDeadline(
      () =>
        browser.scripting.executeScript({
          target: { tabId, documentIds: [documentId] },
          world: "MAIN",
          files: ["/video-intro.js"],
        }),
      signal,
    );
    if (main?.documentId !== documentId || main.result === null) return null;
    const parsed = introduction.safeParse(main.result);
    if (!parsed.success) return "";
    return parsed.data.key === videoKey(video) ? parsed.data.text : null;
  } catch {
    return null;
  }
}
