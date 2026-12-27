// Decides how much of a page to hand to the extractor before parsing starts.
// The extractor's parse is synchronous and clones the document, so a huge page
// would block the page's main thread; a cheap count picks a smaller scope
// first instead of parsing everything and truncating afterwards.
import { translationCount } from "./translation-host";
import type { ReadScope } from "./types";

/** Initial limits; adjust from bench data, not by guessing. */
export const MAX_ELEMENTS = 15_000;
export const MAX_TEXT_CHARS = 300_000;

export type Size = { elements: number; text: number };

export function measure(root: Element): Size {
  return {
    elements: root.getElementsByTagName("*").length - translationCount(root),
    text: root.textContent?.length ?? 0,
  };
}

export const fits = (size: Size) => size.elements <= MAX_ELEMENTS && size.text <= MAX_TEXT_CHARS;

export function mainCandidate(doc: Document): Element | null {
  return doc.querySelector("main, [role=main]") ?? doc.querySelector("article");
}

export type Plan = { scope: ReadScope; root: Element };

export function planScope(doc: Document): Plan | null {
  const body = doc.body;
  if (!body) return null;
  if (fits(measure(body))) return { scope: "full", root: body };
  const main = mainCandidate(doc);
  if (main && fits(measure(main))) return { scope: "main-subtree", root: main };
  return { scope: "text-fallback", root: main ?? body };
}
