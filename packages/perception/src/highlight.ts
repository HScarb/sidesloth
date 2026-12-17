// Shows a chunk on the page with the CSS Custom Highlight API: the page's DOM
// is not changed, and the style lives in an adopted constructed stylesheet.
import { locate } from "./anchor";
import type { TextAnchor } from "./types";

export const HIGHLIGHT_NAME = "sidesloth-cite";
const STYLE = `::highlight(${HIGHLIGHT_NAME}) { background-color: #fde047; color: inherit; }`;
const sheets = new WeakMap<Document, CSSStyleSheet>();

type Registry = { set(name: string, value: unknown): void; delete(name: string): boolean };
type Highlights = { registry: Registry; create(range: Range): unknown };

function highlights(doc: Document): Highlights | null {
  const view = doc.defaultView as
    | (typeof globalThis & { Highlight?: new (r: Range) => unknown })
    | null;
  const registry = (view?.CSS as { highlights?: Registry } | undefined)?.highlights;
  const Highlight = view?.Highlight;
  if (!registry || !Highlight) return null;
  return { registry, create: (range) => new Highlight(range) };
}

function adoptStyle(doc: Document) {
  if (sheets.has(doc) || !doc.defaultView) return;
  const sheet = new doc.defaultView.CSSStyleSheet();
  sheet.replaceSync(STYLE);
  doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
  sheets.set(doc, sheet);
}

export type HighlightResult = "shown" | "not-found" | "ambiguous";

/** Highlights the anchor's span and scrolls it into view; calling it again replaces the highlight. */
export function highlight(doc: Document, anchor: TextAnchor): HighlightResult {
  const found = locate(doc, anchor);
  if (found.status !== "found") return found.status;
  const api = highlights(doc);
  if (api) {
    adoptStyle(doc);
    api.registry.set(HIGHLIGHT_NAME, api.create(found.range));
  }
  const start = found.range.startContainer;
  const element = start.nodeType === 1 ? (start as Element) : start.parentElement;
  element?.scrollIntoView({ block: "center", behavior: "smooth" });
  return "shown";
}

export function clearHighlight(doc: Document): void {
  highlights(doc)?.registry.delete(HIGHLIGHT_NAME);
}
