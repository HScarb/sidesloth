// The contract between highlight.js and PageAccess.highlight: highlight.js
// stores a handler under Symbol.for(HANDLER_KEY) in the page's isolated world,
// and executeScript calls it there. Functions passed to executeScript are
// serialized, so they receive the key as an argument instead of importing it.
export const HANDLER_KEY = "sidesloth.highlight";

export type ShowResult = "shown" | "not-found" | "ambiguous" | "invalid";

export type HighlightHandler = {
  show(anchor: unknown): ShowResult;
  clear(): void;
};
