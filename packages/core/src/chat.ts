import type { CallRecord, LlmError } from "@sidesloth/llm";
import type { PageDoc } from "@sidesloth/perception";
import type { UIMessage } from "ai";
import type { Citation } from "./types";

export type PageRef = { tabId: number; url: string; title: string };
/** Text the reader selected on a page and attached to a question. n is unique within the message. */
export type Excerpt = PageRef & { n: number; text: string; documentId: string | null };
/** A file the reader attached. Its content is stored apart, under the same id. */
export type Attachment = {
  id: string;
  kind: "image" | "pdf" | "text";
  name: string;
  mediaType: string;
  bytes: number;
  /** Per cent of a text file that fits; absent when all of it does. */
  kept?: number;
};
export type Source = Citation & PageRef & { documentId: string };
export type AgentTab = PageRef & {
  loaded: boolean;
  access: "granted" | "needs-grant" | "unsupported";
};
export interface AgentTabs {
  list(): Promise<AgentTab[]>;
  inspect(tabId: number): Promise<AgentTab | undefined>;
  read(tab: AgentTab): Promise<{ doc: PageDoc; documentId: string } | string>;
}

/** ad: a video page is playing an ad, so its captions cannot be read yet. */
export type PageError = "ad" | "changed" | "timeout" | "no-access" | "empty" | "injection-failed";
export type SkippedPage = Pick<PageRef, "tabId" | "title"> & { error: PageError };
export type TurnState = { skippedPages?: SkippedPage[] } & (
  | { status: "running" | "waiting" | "done" | "stopped" | "interrupted" }
  | {
      status: "failed";
      kind: "error" | "cut-off" | "full" | "steps" | "no-tools";
      error?: LlmError;
      pageError?: PageError;
    }
);

export type Mode = "qa" | "agent";
/** Who wrote an answer's reasoning and provider state: only that model may be sent them again. */
export type StateSource = { provider: string; model: string; protocol: string };
export type ChatMetadata = { mode: Mode; createdAt: number } & (
  | { windowId: number; kind?: "summary" | "question" }
  | {
      model: string;
      calls: CallRecord[];
      updatedAt: number;
      work?: { activeMs: number; thoughts: number[] };
      runId: string;
      turn: TurnState;
      source?: StateSource;
    }
);
export type ChatDataParts = {
  trimmed: null;
  page: PageRef;
  excerpt: Excerpt;
  file: Attachment;
  sources: Source[];
  // Keep full tab identities local for navigation checks across approvals.
  tabs: AgentTab[];
  approval: PageRef & { toolCallId: string; reason: "grant" | "load" };
};
export type ChatMessage = UIMessage<ChatMetadata, ChatDataParts> & {
  role: "user" | "assistant";
  metadata: ChatMetadata;
};
export type ChatPart = ChatMessage["parts"][number];
