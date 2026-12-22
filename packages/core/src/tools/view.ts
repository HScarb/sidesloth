// A view of a page as the model reads it, cut to what fits.
import type { View } from "@sidesloth/actions";
import { cutToTokens, estimateTokens } from "../budget";
import { fence } from "../prompts";

export const MAX_VIEW_TOKENS = 3000;

/** Keeps page order and gives up the lines furthest from the screen first. */
function nearest(lines: View["lines"], limit: number) {
  const sized = lines.map(([text, far], index) => {
    const line = fence(cutToTokens(text, 400));
    return { line, far, index, size: estimateTokens(line) + 1 };
  });
  let left = limit;
  const kept = [...sized]
    .sort((a, b) => a.far - b.far || a.index - b.index)
    .filter(({ size }) => {
      left -= size;
      return left >= 0;
    });
  return {
    lines: kept.sort((a, b) => a.index - b.index).map(({ line }) => line),
    dropped: sized.length - kept.length,
  };
}

const counted = (count: number, where: string) =>
  count ? [`(${count} controls ${where}, not shown. Use find or scroll)`] : [];

export function renderView(view: View, tabId: number, room = MAX_VIEW_TOKENS) {
  const { lines, dropped } = nearest(view.lines, Math.min(room, MAX_VIEW_TOKENS) - 150);
  const [at, of] = view.screen;
  return [
    `Tab ${tabId}, screen ${at} of ${of}`,
    "<page>",
    fence(cutToTokens(`${view.title} ${view.url}`.replace(/\s+/g, " "), 100)),
    ...counted(view.above, "above"),
    ...lines,
    ...(dropped ? [`(${dropped} lines further away, not shown. Use find, ref or scroll)`] : []),
    ...counted(view.below, "below"),
    "</page>",
  ].join("\n");
}
