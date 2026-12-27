/** Where a chunk starts and ends in the page's text, used to find it again for highlighting. */
export type TextAnchor = {
  /** About 80 characters from the start of the chunk, whitespace collapsed. */
  start: string;
  /** About 80 characters from the end of the chunk; a highlight runs from start to end. */
  end: string;
};

export type Chunk = {
  /** "c1", "c2", ... in document order; only meaningful within one snapshotId. */
  id: string;
  /** Heading path the chunk sits under, outermost first. */
  headings: readonly string[];
  /** Markdown for this chunk, about 1200 characters, never crossing an h1 to h3 section. */
  text: string;
  anchor: TextAnchor;
  /** Seconds this passage covers; set only for a video's captions. */
  time?: { start: number; end: number };
};

export type ReadScope = "full" | "main-subtree" | "text-fallback";

export type PageDoc = {
  /** FNV-1a 64 of the URL and every chunk's text; changes when the content changes. */
  snapshotId: string;
  url: string;
  title: string;
  lang: string | null;
  byline: string | null;
  published: string | null;
  chunks: readonly Chunk[];
  chars: number;
  /** Which part of a large page was read. */
  scope: ReadScope;
  /** True when maxChars cut the page short and later chunks were dropped. */
  truncated: boolean;
  /** Explicit signs of unavailable content, not a completeness guarantee. */
  restriction?: "folded" | "login";
};

export type ReadResult = { ok: true; doc: PageDoc } | { ok: false; reason: "empty" };
