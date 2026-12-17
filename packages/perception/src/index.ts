// Page reading for sidesloth. Runs only inside the page (reader.js and
// highlight.js); the side panel imports types and the result schema only.
export { readPage } from "./read";
export type { Chunk, PageDoc, ReadResult, ReadScope, TextAnchor } from "./types";
