// Page reading for sidesloth. Runs only inside the page (reader.js and
// highlight.js); the side panel imports types and the result schema only.
import { readability } from "./extract-readability";
import { type ReadOptions, readPageWith } from "./read";
import type { ReadResult } from "./types";

export function readPage(doc: Document, opts: ReadOptions = {}): Promise<ReadResult> {
  return readPageWith(doc, readability, opts);
}

export type { Chunk, PageDoc, ReadResult, ReadScope, TextAnchor } from "./types";
