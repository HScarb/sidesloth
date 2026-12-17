// Finds a chunk's anchor in the live page. Whitespace is ignored from the
// start: block boundaries in the extracted text do not exist as characters in
// the page's text nodes. If that fails, case is ignored too. An anchor maps
// to the shortest span from a start match to an end match; one span is
// "found", several are "ambiguous".
import { SKIPPED_SELECTOR } from "./blocks";
import type { TextAnchor } from "./types";

export type Located = { status: "found"; range: Range } | { status: "not-found" | "ambiguous" };

const SHOW_TEXT = 4;
const MAX_SPAN = 40_000;
const SPACE = /\s/;

type Index = {
  strict: string;
  relaxed: string;
  node: Int32Array;
  offset: Int32Array;
  nodes: Text[];
};

function buildIndex(doc: Document): Index | null {
  const root = doc.body;
  if (!root) return null;
  const nodes: Text[] = [];
  const nodeOf: number[] = [];
  const offsetOf: number[] = [];
  let strict = "";
  let relaxed = "";
  const walker = doc.createTreeWalker(root, SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest(SKIPPED_SELECTOR)) continue;
    const text = node.nodeValue ?? "";
    const index = nodes.push(node as Text) - 1;
    for (let i = 0; i < text.length; i++) {
      const char = text[i] ?? "";
      if (SPACE.test(char)) continue;
      const lower = char.toLowerCase();
      strict += char;
      relaxed += lower.length === 1 ? lower : char;
      nodeOf.push(index);
      offsetOf.push(i);
    }
  }
  return {
    strict,
    relaxed,
    node: Int32Array.from(nodeOf),
    offset: Int32Array.from(offsetOf),
    nodes,
  };
}

const squash = (text: string) => text.replace(/\s+/g, "");

function occurrences(haystack: string, needle: string): number[] {
  const found: number[] = [];
  if (!needle) return found;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    found.push(at);
  }
  return found;
}

function spans(haystack: string, start: string, end: string): [number, number][] {
  const starts = occurrences(haystack, start);
  const ends = occurrences(haystack, end);
  const pairs = new Map<number, number>();
  let s = 0;
  for (const e of ends) {
    const last = e + end.length;
    while (s + 1 < starts.length && (starts[s + 1] ?? Infinity) <= e) s++;
    const begin = starts[s];
    if (begin === undefined || begin > e || last - begin > MAX_SPAN) continue;
    if (begin + start.length > last) continue;
    if (!pairs.has(begin)) pairs.set(begin, last);
  }
  return [...pairs];
}

export function locate(doc: Document, anchor: TextAnchor): Located {
  const index = buildIndex(doc);
  if (!index) return { status: "not-found" };
  const start = squash(anchor.start);
  const end = squash(anchor.end);
  let found = spans(index.strict, start, end);
  if (!found.length) found = spans(index.relaxed, start.toLowerCase(), end.toLowerCase());
  if (!found.length) return { status: "not-found" };
  if (found.length > 1) return { status: "ambiguous" };
  const [[begin, last]] = found as [[number, number]];
  const range = doc.createRange();
  const at = (position: number) =>
    [index.nodes[index.node[position] ?? 0] as Text, index.offset[position] ?? 0] as const;
  const [startNode, startOffset] = at(begin);
  const [endNode, endOffset] = at(last - 1);
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset + 1);
  return { status: "found", range };
}
