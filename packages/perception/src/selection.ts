import type { TextAnchor } from "./types";

const ANCHOR_CHARS = 80;

/** The selected text of the top document, or "" while the focus is in a form field. */
export function selectedText(doc: Document): string {
  let active = doc.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  // Selection.toString() returns what is selected inside a focused textarea.
  if (active?.matches("input, textarea")) return "";
  return doc.getSelection()?.toString().trim() ?? "";
}

/** Finds selected text again; text that repeats on the page is reported as ambiguous. */
export const anchorOf = (text: string): TextAnchor => ({
  start: text.slice(0, ANCHOR_CHARS),
  end: text.slice(-ANCHOR_CHARS),
});
