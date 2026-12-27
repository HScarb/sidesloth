import { toBlocks } from "./blocks";
import { toChunks } from "./chunk";
import { type Extracted, type Extractor, UNAVAILABLE } from "./extract";
import { fnv1a64 } from "./hash";
import { planScope } from "./scope";
import { textBlocks } from "./text";
import type { ReadResult } from "./types";

export const DEFAULT_MAX_CHARS = 200_000;

/** A detached document holding a copy of one subtree, so the extractor never sees the rest. */
function isolate(doc: Document, root: Element): Document {
  const copy = doc.implementation.createHTMLDocument(doc.title);
  copy.body.appendChild(copy.importNode(root, true));
  return copy;
}

export type ReadOptions = { maxChars?: number; article?: boolean };

function restriction(doc: Document) {
  const root = doc.querySelector("article") ?? doc.querySelector("main,[role=main]") ?? doc.body;
  if (root.querySelector("input[type=password]")) return "login";
  if (root.querySelector("details:not([open])")) return "folded";
  return undefined;
}

/** Reads a page with the given extractor; index.ts binds the production one. */
export async function readPageWith(
  doc: Document,
  extract: Extractor,
  opts: ReadOptions = {},
): Promise<ReadResult> {
  const plan = planScope(doc);
  if (!plan) return { ok: false, reason: "empty" };
  const view = (doc.defaultView ?? globalThis) as typeof globalThis;
  let meta: Omit<Extracted, "body"> = { title: null, byline: null, published: null, lang: null };
  let blocks = [] as ReturnType<typeof toBlocks>;
  let scope = plan.scope;
  const extracted =
    scope === "text-fallback"
      ? null
      : extract(scope === "full" ? doc : isolate(doc, plan.root), view, opts.article);
  if (extracted) {
    meta = extracted;
    blocks = toBlocks(extracted.body);
  } else {
    // No article found, or the page is too large to hand to the extractor.
    scope = "text-fallback";
    blocks = await textBlocks(
      plan.root,
      opts.article ? { skip: UNAVAILABLE, maxChars: Infinity, preserveLines: false } : undefined,
    );
  }
  const { chunks, chars, truncated } = toChunks(blocks, opts.maxChars ?? DEFAULT_MAX_CHARS);
  // With nothing to extract, the extractor falls back to echoing the title.
  const onlyTitle = chunks.length === 1 && chunks[0]?.text.trim() === doc.title.trim();
  if (!chunks.length || onlyTitle) return { ok: false, reason: "empty" };
  const url = doc.URL;
  return {
    ok: true,
    doc: {
      snapshotId: fnv1a64([url, ...chunks.map((chunk) => chunk.text)]),
      url,
      title: meta.title ?? doc.title.trim(),
      lang: doc.documentElement.getAttribute("lang")?.trim() || meta.lang,
      byline: meta.byline,
      published: meta.published,
      chunks,
      chars,
      scope,
      truncated,
      ...(opts.article && { restriction: restriction(doc) }),
    },
  };
}
