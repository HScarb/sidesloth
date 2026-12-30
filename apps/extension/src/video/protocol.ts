// What the box on a video page and the background say to each other over one
// port. One connection carries one request; closing it stops the work.
import type { LlmErrorKind } from "@sidesloth/llm";
import type { Messages } from "../ui/i18n";

export const VIDEO_PORT = "sidesloth-video";

// Home still needs a live, complete track on the same post as the detail page.
export const DIRECT_X_FEED = import.meta.env.MODE === "e2e" || import.meta.env.MODE === "test";

export type VideoRequest =
  /**
   * auto: the page was opened. user: the reader asked. fresh: again, ignoring
   * the saved one. key names the video the box is for; the background only
   * uses it to wait until the tab's own address says the same.
   */
  | { type: "start"; mode: "auto" | "user" | "fresh"; key: string }
  /** A one-use selection in the sending document, never a client-supplied cache key. */
  | {
      type: "start-x";
      selectionId: string;
      postId: string;
      mediaId: string;
      mode: "user" | "fresh";
    }
  | { type: "auto"; value: boolean }
  | { type: "show"; value: boolean }
  /** The box's words: a page cannot read the package's other languages. */
  | { type: "messages" }
  | { type: "options" }
  /** The box may identify a finished result, never supply the text or time. */
  | {
      type: "panel";
      handoff?: { key: string; revision: string; chapterIndex?: number | undefined } | undefined;
    };

/** Why an opened page waits for a click. */
export type ManualReason = "off" | "private" | "long";
export type VideoFailure =
  | "no-captions"
  | "login-required"
  | "ad"
  | "changed"
  | "unavailable"
  | "no-provider"
  | "settings-unreadable"
  | "cut-off"
  | "filtered"
  | "empty"
  | LlmErrorKind;

export type VideoEvent =
  /** null: the browser's language. */
  | { type: "messages"; messages: Messages | null }
  | { type: "ready"; auto: boolean }
  /** The reader turned the box off for this site. */
  | { type: "hidden" }
  | { type: "manual"; reason: ManualReason }
  | { type: "progress"; done: number; total: number }
  /** An increment of the answer; times are already links like [2:15](time:135). */
  | { type: "text"; text: string }
  | { type: "done"; model: string; cached: boolean; revision?: string | undefined }
  /** detail: the exact error, shown under the message. */
  | { type: "failed"; reason: VideoFailure; detail?: string };
