import { toBlocks } from "./blocks";
import { toChunks } from "./chunk";
import { extract } from "./extract";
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

export async function readPage(
  doc: Document,
  opts: { maxChars?: number } = {},
): Promise<ReadResult> {
  const plan = planScope(doc);
  if (!plan) return { ok: false, reason: "empty" };
  const view = (doc.defaultView ?? globalThis) as typeof globalThis;
  let meta: {
    title: string | null;
    byline: string | null;
    published: string | null;
    lang: string | null;
  } = {
    title: null,
    byline: null,
    published: null,
    lang: null,
  };
  let blocks = [] as ReturnType<typeof toBlocks>;
  if (plan.scope === "text-fallback") {
    blocks = await textBlocks(plan.root);
  } else {
    const extracted = extract(plan.scope === "full" ? doc : isolate(doc, plan.root), view);
    meta = extracted;
    blocks = toBlocks(extracted.body);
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
      scope: plan.scope,
      truncated,
    },
  };
}
