import type { CallRecord, LlmError } from "@sidesloth/llm";
import type { TextAnchor } from "@sidesloth/perception";
import type { Attachment, Excerpt } from "./chat";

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

export type Turn = {
  question: string;
  excerpts?: readonly Excerpt[];
  attachments?: readonly Attachment[];
  answer: string;
};
/** tag is BCP 47. With followQuestion it only covers summaries and questions of unclear language. */
export type OutputLang = { tag: string; followQuestion: boolean };
export type FlowOptions = {
  signal: AbortSignal;
  outputLang: OutputLang;
  /** The reader's own system prompt, added after the built-in one. Video summaries leave it out. */
  instructions?: string;
  /** The model's context window when known. */
  contextTokens?: number;
};
