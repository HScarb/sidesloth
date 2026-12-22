// Numbers every citable chunk once per run, and rewrites the model's [n]
// markers into [n](cite:n) as text streams in, holding back a marker split
// across two increments. Numbers not in the sources stay as text and are counted.
import type { Chunk, PageDoc } from "@sidesloth/perception";
import type { Citation } from "./types";

export type Numbered = { label: number; doc: PageDoc; chunk: Chunk };

const EXCERPT = 200;

export function numberChunks(docs: readonly PageDoc[]): Numbered[] {
  const out: Numbered[] = [];
  for (const doc of docs)
    for (const chunk of doc.chunks) out.push({ label: out.length + 1, doc, chunk });
  return out;
}

export function toCitation({ label, doc, chunk }: Numbered): Citation {
  const plain = chunk.text
    .replace(/^#+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return {
    label,
    url: doc.url,
    snapshotId: doc.snapshotId,
    chunkId: chunk.id,
    anchor: chunk.anchor,
    excerpt: Array.from(plain).slice(0, EXCERPT).join(""),
    ...(chunk.time && { time: chunk.time }),
  };
}

const MARKER = /\[(\d{1,4}(?:\s*,\s*\d{1,4})*)\](?!\()/g;
/** A possibly unfinished marker at the end of the text. */
const OPEN = /\[[\d,\s]*$/;

export function createCitationRewriter(valid: ReadonlySet<number>) {
  let pending = "";
  let invalid = 0;
  const rewrite = (text: string) =>
    text.replace(MARKER, (whole, list: string) => {
      const labels = list.split(",").map((part) => Number(part.trim()));
      if (labels.every((label) => valid.has(label))) {
        return labels.map((label) => `[${label}](cite:${label})`).join("");
      }
      invalid += labels.filter((label) => !valid.has(label)).length;
      return whole;
    });
  return {
    push(chunk: string): string {
      const text = pending + chunk;
      const open = OPEN.exec(text);
      const ready = open && open[0].length <= 24 ? text.slice(0, open.index) : text;
      pending = text.slice(ready.length);
      return rewrite(ready);
    },
    flush(): string {
      const rest = rewrite(pending);
      pending = "";
      return rest;
    },
    invalid: () => invalid,
  };
}
