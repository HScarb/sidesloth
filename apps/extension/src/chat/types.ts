import type { AgentTab, ChatMessage, Excerpt, Mode } from "@sidesloth/core";
import type { ChatStore, ConversationRow } from "../platform/chat-store";
import type {
  Access,
  PageAccess,
  PageSelection,
  ReadFailure,
  Snapshot,
  TargetTab,
} from "../platform/page-access";
import type { Progress, Reply } from "../platform/protocol";
import type { ModelsRead } from "../platform/settings";
import type { Field } from "../recording/timeline";
import type { PanelErrorKind } from "../ui/errors";
import type { DraftFile, FileNote } from "./files";
import type { Frames } from "./stream-text";
import type { VideoDraft } from "./video-draft";

export type DocState =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "ready"; snapshot: Snapshot }
  /** grant-button when the URL is known, click-toolbar when the browser gave none. */
  | { status: "no-access"; how: "grant-button" | "click-toolbar" }
  | { status: "failed"; reason: Exclude<ReadFailure, "cancelled" | "no-access"> | "unsupported" };

export type ActiveRecording = NonNullable<Extract<Reply, { ok: true }>["recordings"]>[number];
export type RecordingDraft =
  | { network: true; indices?: number[]; label?: string; preview?: string }
  | { id: string; indices?: number[]; label?: string; preview?: string }
  | { origin: string; tabId: number; fields: Field[]; reload: boolean; label?: string };

export type ChatState = {
  videoOffer?: VideoDraft | undefined;
  video?: VideoDraft | undefined;
  parked?: boolean;
  recording?: RecordingDraft | undefined;
  recordings?: ActiveRecording[];
  recordingsVersion?: number;
  target: TargetTab | null;
  access: Access | "checking";
  doc: DocState;
  includePage: boolean;
  refs: AgentTab[];
  /** What is selected on the current page. It is neither saved nor sent until added. */
  selection: PageSelection | null;
  excerpts: Excerpt[];
  files: DraftFile[];
  /** Some are still being read or scaled down. */
  addingFiles: boolean;
  /** Why files the reader just picked were not added. */
  fileNotes: FileNote[];
  /** The reader is picking an area on the page. */
  capturing: boolean;
  mode: Mode;
  toolSupport: boolean | undefined;
  conversationId: string | null;
  messages: ChatMessage[];
  hasEarlier: boolean;
  history: ConversationRow[];
  sending: boolean;
  streaming: { messageId: string; progress: Progress | null } | null;
  error: PanelErrorKind | null;
};

export type CitationOutcome =
  | "shown"
  | { fallback: "not-found" | "ambiguous" | "content-changed" | "other-page"; excerpt: string };

export type ChatDeps = {
  page: PageAccess;
  store: Pick<
    ChatStore,
    | "get"
    | "list"
    | "addFiles"
    | "removeFiles"
    | "file"
    | "recording"
    | "recordings"
    | "recordingRow"
    | "conversationRecordings"
    | "recordingConversations"
  >;
  /** The three model settings keys, kept current by the caller. */
  models: () => ModelsRead;
  frames?: Frames;
};
