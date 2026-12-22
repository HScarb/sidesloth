// BM25 retrieval over chunks with MiniSearch. The index is built in batches
// (addAllAsync) so a long page does not block the side panel.
import MiniSearch from "minisearch";
import type { Numbered } from "./citations";
import { tokenize } from "./tokenize";

type Entry = { id: number; text: string; heading: string };

const TOP = 6;

export async function buildIndex(passages: readonly Numbered[]) {
  const index = new MiniSearch<Entry>({
    fields: ["text", "heading"],
    tokenize,
    processTerm: (term) => term,
    searchOptions: {
      boost: { heading: 2 },
      combineWith: "OR",
      tokenize,
      processTerm: (term) => term,
    },
  });
  await index.addAllAsync(
    passages.map((p) => ({ id: p.label, text: p.chunk.text, heading: p.chunk.headings.join(" ") })),
    { chunkSize: 50 },
  );
  return index;
}

/** Top matches, each followed by its neighbours in the same page, best match first. */
export function retrieve(
  index: MiniSearch<Entry>,
  passages: readonly Numbered[],
  query: string,
  top = TOP,
): Numbered[] {
  const byLabel = new Map(passages.map((p) => [p.label, p]));
  const chosen = new Map<number, Numbered>();
  for (const hit of index.search(query).slice(0, top)) {
    const passage = byLabel.get(Number(hit.id));
    if (!passage) continue;
    for (const label of [passage.label, passage.label - 1, passage.label + 1]) {
      const near = byLabel.get(label);
      if (near?.doc === passage.doc && !chosen.has(label)) chosen.set(label, near);
    }
  }
  return [...chosen.values()];
}
