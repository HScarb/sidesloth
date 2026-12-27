// The text-fallback scope for pages too large to hand to the extractor: walk
// text nodes directly, group them by their nearest block element, and give the
// main thread back every few milliseconds.
import { BLOCK_SELECTOR, type Block, collapse, SKIPPED_SELECTOR } from "./blocks";
import { createSlicer } from "./yield";

const SHOW_ELEMENT = 1;
const SHOW_TEXT = 4;
const NODES_PER_CHECK = 200;

export async function textBlocks(
  root: Element,
  options?: { skip: string; maxChars: number; preserveLines: boolean },
): Promise<Block[]> {
  const mask = options?.preserveLines ? SHOW_TEXT | SHOW_ELEMENT : SHOW_TEXT;
  const walker = root.ownerDocument.createTreeWalker(root, mask);
  const skip = options ? `${SKIPPED_SELECTOR},${options.skip}` : SKIPPED_SELECTOR;
  let left = options?.maxChars ?? Infinity;
  const slice = createSlicer();
  const out: Block[] = [];
  let owner: Element | null = null;
  let buffer = "";
  const flush = () => {
    if (!owner) return;
    const plain = collapse(buffer);
    buffer = "";
    if (!plain) return;
    const heading = /^h([1-6])$/.exec(owner.localName);
    out.push(
      heading
        ? { kind: "heading", level: Number(heading[1]), plain }
        : { kind: "text", markdown: plain, plain },
    );
  };
  let count = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++count % NODES_PER_CHECK === 0) await slice();
    if (node.nodeType === 1) {
      if ((node as Element).localName === "br") flush();
      continue;
    }
    const parent = node.parentElement;
    if (!parent || parent.closest(skip)) continue;
    const block = parent.closest(BLOCK_SELECTOR) ?? root;
    if (block !== owner) {
      flush();
      owner = block;
    }
    const value = node.nodeValue ?? "";
    if (!options) {
      buffer += value;
      continue;
    }
    const text = value.slice(0, left);
    if (options.preserveLines && text.includes("\n")) {
      const lines = text.split("\n");
      for (const [index, line] of lines.entries()) {
        if (index) flush();
        buffer += line;
      }
    } else buffer += text;
    left -= text.length;
    if (left <= 0) break;
  }
  flush();
  return out;
}
