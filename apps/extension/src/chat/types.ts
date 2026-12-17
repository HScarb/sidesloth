import type { AnswerEvent, Citation, FlowOptions, Turn } from "@sidesloth/core";
import type { CallRecord, Llm, ProviderConfig } from "@sidesloth/llm";
import type { PageDoc } from "@sidesloth/perception";
import type { ChatStore } from "../platform/chat-store";
import type { Access, PageAccess, ReadFailure, Snapshot, TargetTab } from "../platform/page-access";
import type { SettingsRead } from "../platform/settings";
import type { PanelErrorKind } from "../ui/errors";
import type { Frames } from "./stream-text";

export type DocState =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "ready"; snapshot: Snapshot }
  /** grant-button when the URL is known, click-toolbar when the browser gave none. */
  | { status: "no-access"; how: "grant-button" | "click-toolbar" }
  | { status: "failed"; reason: Exclude<ReadFailure, "cancelled" | "no-access"> | "unsupported" };

export type Message = {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  kind: "question" | "summary" | "answer";
  text: string;
  citations: readonly Citation[];
  status: "streaming" | "done" | "stopped" | "error";
  error: PanelErrorKind | null;
  calls: readonly CallRecord[];
  createdAt: number;
  updatedAt: number;
};

export type ChatState = {
  target: TargetTab | null;
  access: Access | "checking";
  doc: DocState;
  messages: Message[];
  streaming: { messageId: string; progress: { done: number; total: number } | null } | null;
  error: PanelErrorKind | null;
};

export type CitationOutcome =
  | "shown"
  | { fallback: "not-found" | "ambiguous" | "content-changed" | "other-page"; excerpt: string };

export type Flows = {
  summarize(doc: PageDoc, llm: Llm, opts: FlowOptions): AsyncIterable<AnswerEvent>;
  ask(
    input: { question: string; docs: readonly PageDoc[]; history: readonly Turn[] },
    llm: Llm,
    opts: FlowOptions,
  ): AsyncIterable<AnswerEvent>;
};

export type ChatDeps = {
  page: PageAccess;
  store: ChatStore;
  settings: () => SettingsRead;
  llmFor: (provider: ProviderConfig) => Llm;
  /** BCP 47 tag for answers, normally the browser UI language. */
  language: () => string;
  /** Loaded lazily in production so the flows stay out of the first load. */
  flows: () => Promise<Flows>;
  frames?: Frames;
  now?: () => number;
  newId?: () => string;
};
