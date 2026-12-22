import type { CallRecord, LlmError } from "@sidesloth/llm";
import type { TextAnchor } from "@sidesloth/perception";

/** A clickable citation. label is the number shown in the answer, meaningful only within it. */
export type Citation = {
  label: number;
  url: string;
  snapshotId: string;
  chunkId: string;
  anchor: TextAnchor;
  /** About 200 characters from the start of the chunk, shown when it cannot be located. */
  excerpt: string;
  /** Seconds into the video; set only when the source is a video's captions. */
  time?: { start: number; end: number };
};

export type AnswerEvent =
  /** Always first: the chunks this answer may cite. */
  | { type: "sources"; sources: readonly Citation[] }
  /** Grouped summaries of long pages report progress. */
  | { type: "progress"; done: number; total: number }
  | { type: "reasoning"; text: string }
  /** Markdown increments; citations are already rewritten to [n](cite:n). */
  | { type: "text"; text: string }
  /** Always last. */
  | {
      type: "end";
      outcome: "success" | "failed" | "cancelled";
      error: LlmError | null;
      finish: CallRecord["finish"];
      calls: readonly CallRecord[];
      /** Citations the model made up (not in sources), left as plain text. */
      invalidCitations: number;
    };

export type Turn = { question: string; answer: string };
/** outputLang is a BCP 47 tag; contextTokens is the model's context window when known. */
export type FlowOptions = { signal: AbortSignal; outputLang: string; contextTokens?: number };
