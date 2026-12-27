import type { Failure, PageStep, Prepared, Pulse, StepError, View } from "@sidesloth/actions";
import type { CallRecord, LlmError } from "@sidesloth/llm";
import type { PageDoc } from "@sidesloth/perception";
import type { UIMessage } from "ai";
import type { AskKind, UserReason } from "./tools/classify";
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
  /** A text copy sent by the user can reopen the original local document. */
  markdownId?: string;
};
export type MarkdownTask = "extract" | "supplement" | "digest";
export type MarkdownRef = {
  id: string;
  name: string;
  chars: number;
  sections: number;
  kind: MarkdownTask;
  partial?: "folded" | "login" | "truncated" | "fallback";
  parentId?: string;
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
  /** The tab's current document, or exactly the one given; a string says why not. */
  attach(tab: Pick<PageRef, "tabId" | "url">, documentId?: string): Promise<AgentPage | string>;
  /** Opens an address in a new tab or in the given one, or goes back in it. */
  open(target: { url: string; tabId?: number } | { back: number }): Promise<AgentTab | string>;
}

/** lost: the document is gone. no-answer: it may still have done what it was told. */
export type PageProblem = StepError | "lost" | "no-answer" | "not-seen" | "not-written";
export type PageFailure = Omit<Failure, "error"> & { error: PageProblem };
export type Outcome =
  | PageFailure
  | {
      ok: true;
      /** The tab now shows another document. */
      moved: boolean;
      /** What happened on the page, as long as it is the same one. */
      pulse: Pulse | null;
      was?: string;
      open?: string;
      edge?: boolean;
    };

/** One document in the hands of the tools, until release ends all that was started on it. */
export interface AgentPage extends PageRef {
  documentId: string;
  view(o: { letter: string; find?: string; within?: number }): Promise<View | PageFailure>;
  prepare(step: PageStep, letter: string): Promise<Prepared | PageFailure>;
  /** Does the step and waits for the page to come to rest. guard stops any form from being sent. */
  perform(step: PageStep, o: { guard: boolean }): Promise<Outcome>;
  /** The page after a step, with enough around the screen to tell news from what moved. */
  after(letter: string): Promise<View | PageFailure>;
  /** The model has been shown the page as it is now. */
  shown(): Promise<void>;
  /** With an element, it is left pointed out to the reader for a while. */
  release(mark?: number): Promise<void>;
}

/** A document the model has seen. Its letter starts every ref to an element in it. */
export type DocRef = PageRef & { letter: string; documentId: string };
/** What the page tools remember for the whole conversation. */
export type PageContext = {
  docs: DocRef[];
  /** Sites the reader agreed to use together with what was read elsewhere. */
  sites: string[];
  /** Tabs the Agent opened. */
  opened: number[];
};

export type ActStep = {
  do: string;
  ref?: string;
  /** What the page calls it. */
  role?: string;
  name?: string;
  value?: string;
  status: "done" | "failed" | "unknown" | "denied" | "user";
  /** In our words, for the model. */
  note?: string;
  submitted?: true;
  /** The reader agreed to it. */
  confirmed?: true;
};
/** How far one act or open_page call has come. Written before anything is done to a page. */
export type ActRecord = {
  toolCallId: string;
  total: number;
  /** The step after the last in steps was begun; whether it was done is not known until it is in there. */
  started: boolean;
  steps: ActStep[];
  /** What changed on the page, in its own words. */
  changes: string[];
};

/** What the reader is asked about, read from the page. It is compared again before it is done. */
export type PageAction = {
  do: string;
  kind: AskKind | null;
  /** Set when only the reader may do it. */
  mine: UserReason | null;
  role: string;
  name: string;
  row: string;
  /** Where the form or the link goes. */
  to: string;
  fields: [name: string, value: string][];
  /** All of the text that would be written. */
  text: string;
};

/** ad: a video page is playing an ad, so its captions cannot be read yet. */
export type PageError = "ad" | "changed" | "timeout" | "no-access" | "empty" | "injection-failed";
export type SkippedPage = Pick<PageRef, "tabId" | "title"> & { error: PageError };
export type TurnState = { skippedPages?: SkippedPage[] } & (
  | { status: "running" | "waiting" | "done" | "stopped" | "interrupted" }
  | {
      status: "failed";
      kind: "error" | "cut-off" | "full" | "steps" | "no-tools" | "stuck";
      error?: LlmError;
      pageError?: PageError;
    }
);

export type Mode = "qa" | "agent";
/** Who wrote an answer's reasoning and provider state: only that model may be sent them again. */
export type StateSource = { provider: string; model: string; protocol: string };
export type ChatMetadata = { mode: Mode; createdAt: number } & (
  | {
      windowId: number;
      video?: { key: string; start?: number | undefined };
      kind?: "summary" | "question" | MarkdownTask;
      markdown?: { id: string; recipient: string; sections?: string[] };
    }
  | {
      markdownTask?: MarkdownTask;
      model: string;
      calls: CallRecord[];
      updatedAt: number;
      work?: { activeMs: number; thoughts: number[] };
      runId: string;
      turn: TurnState;
      source?: StateSource;
      recordingId?: string;
    }
);
export type ChatDataParts = {
  trimmed: null;
  page: PageRef;
  excerpt: Excerpt;
  file: Attachment;
  markdown: MarkdownRef;
  /** User message only. The summary never travels with the reference. */
  recording: { id: string };
  sources: Source[];
  // Keep full tab identities local for navigation checks across approvals.
  tabs: AgentTab[];
  approval: PageRef & { toolCallId: string } & (
      | { reason: "grant" | "load" }
      | { reason: "site"; sites: string[] }
      | { reason: "url"; to: string }
      | { reason: "recording"; upgrade: boolean }
      | { reason: "write"; action: PageAction }
    );
  context: PageContext;
  act: ActRecord;
};
export type ChatMessage = UIMessage<ChatMetadata, ChatDataParts> & {
  role: "user" | "assistant";
  metadata: ChatMetadata;
};
export type ChatPart = ChatMessage["parts"][number];
