// Packs blocks into chunks of about 1200 characters that never cross an h1
// to h3 section, records each chunk's heading path, and cuts an anchor from
// the chunk's plain text. Output depends only on the blocks, so the same page
// always yields the same chunks, ids and snapshot.
import type { Block } from "./blocks";
import type { Chunk } from "./types";

export const TARGET_CHARS = 1200;
const SPLIT_ABOVE = 2000;
const ANCHOR_CHARS = 80;
const MIN_END_CHARS = 12;
const SENTENCE_END = /[。！？；.!?;](?=\s|$)|[。！？；]/g;

type Text = Extract<Block, { kind: "text" }>;

/** Splits a long paragraph at sentence ends so no chunk is much over the target. */
function split(block: Text): Text[] {
  if (block.code || block.markdown.length <= SPLIT_ABOVE) return [block];
  const pieces: string[] = [];
  const text = block.markdown;
  let start = 0;
  while (text.length - start > SPLIT_ABOVE) {
    SENTENCE_END.lastIndex = start + TARGET_CHARS;
    const match = SENTENCE_END.exec(text);
    const end = match && match.index < start + SPLIT_ABOVE ? match.index + 1 : start + TARGET_CHARS;
    pieces.push(text.slice(start, end));
    start = end;
  }
  pieces.push(text.slice(start));
  return pieces
    .map((markdown) => markdown.trim())
    .filter(Boolean)
    .map((markdown) => ({
      kind: "text",
      markdown,
      plain: markdown
        .replace(/^(?:> )*(?:\s*(?:-|\d+\.) )?/, "")
        .replaceAll("`", "")
        .replace(/\s+/g, " ")
        .trim(),
    }));
}

const head = (text: string) => Array.from(text).slice(0, ANCHOR_CHARS).join("").trim();
const tail = (text: string) => Array.from(text).slice(-ANCHOR_CHARS).join("").trim();

/** Trailing labels such as a code block's "js" match all over the page, so the end skips them. */
function lastDistinct(parts: readonly Block[]): string {
  for (let i = parts.length - 1; i > 0; i--) {
    const plain = parts[i]?.plain ?? "";
    if (Array.from(plain).length >= MIN_END_CHARS) return plain;
  }
  return parts[0]?.plain ?? "";
}

export function toChunks(blocks: readonly Block[], maxChars: number) {
  const chunks: Chunk[] = [];
  const path: { level: number; text: string }[] = [];
  let parts: Block[] = [];
  let headings: string[] = [];
  let size = 0;
  let chars = 0;
  let truncated = false;

  const markdown = (block: Block) =>
    block.kind === "heading" ? `${"#".repeat(block.level)} ${block.plain}` : block.markdown;

  const close = () => {
    if (!parts.length) return;
    const text = parts.map(markdown).join("\n\n");
    if (chars + text.length > maxChars) {
      truncated = true;
      parts = [];
      return;
    }
    // Each end of the anchor comes from a single block: the extractor may have
    // dropped page text between blocks (a byline, a table), so text spanning
    // two blocks might not exist on the page.
    chunks.push({
      id: `c${chunks.length + 1}`,
      headings,
      text,
      anchor: { start: head(parts[0]?.plain ?? ""), end: tail(lastDistinct(parts)) },
    });
    chars += text.length;
    parts = [];
    size = 0;
  };

  for (const original of blocks) {
    if (truncated) break;
    if (original.kind === "heading") {
      while (path.length && (path.at(-1)?.level ?? 0) >= original.level) path.pop();
      const onlyHeadings = parts.every((part) => part.kind === "heading");
      if (!onlyHeadings && (original.level <= 3 || size > TARGET_CHARS / 2)) close();
      path.push({ level: original.level, text: original.plain });
      if (!parts.length) headings = path.map((entry) => entry.text);
      parts.push(original);
      size += original.plain.length + 2;
      continue;
    }
    for (const block of split(original)) {
      const length = block.markdown.length + 2;
      const onlyHeadings = parts.every((part) => part.kind === "heading");
      if (parts.length && !onlyHeadings && size + length > TARGET_CHARS) {
        close();
        if (truncated) break;
      }
      if (!parts.length) headings = path.map((entry) => entry.text);
      parts.push(block);
      size += length;
    }
  }
  if (!truncated) close();
  return { chunks, chars, truncated };
}
