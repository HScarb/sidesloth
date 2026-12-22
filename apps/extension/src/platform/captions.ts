import type { CaptionsResult } from "@sidesloth/adapters";
import { captionsResultSchema } from "@sidesloth/adapters/schema";
import { browser } from "wxt/browser";

/** Runs the captions script once in the page's own world. Its answer is untrusted and checked. */
export async function readCaptions(
  tabId: number,
): Promise<{ result: CaptionsResult; documentId?: string }> {
  try {
    const [main] = await browser.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      files: ["/captions.js"],
    });
    const parsed = captionsResultSchema.safeParse(main?.result);
    if (parsed.success) return { result: parsed.data, documentId: main?.documentId };
  } catch {
    // The tab closed or moved on, or access was taken back.
  }
  return { result: { ok: false, reason: "unavailable" } };
}
