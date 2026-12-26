import type { Field, Row } from "./timeline";

export const RECORDING_PORT = "sidesloth-recording";

/** One panel connection owns one offer and, if confirmed, one recording. */
export type Command =
  | { type: "inspect"; windowId: number; conversationId?: string }
  | { type: "start"; fields: Field[]; reload: boolean }
  | { type: "stop" | "discard" };

export type Failure =
  "unavailable" | "sensitive" | "permission" | "restart" | "changed" | "busy" | "interrupted";
export type StopReason = "stopped" | "limit" | "timeout" | "changed" | "revoked" | "interrupted";
export type Update =
  | { type: "grant"; origin: string }
  | {
      type: "ready";
      origin: string;
      reloadAllowed: boolean;
      token: string;
      tabId: number;
      documentId: string;
    }
  | { type: "preparing" }
  | { type: "live"; count: number }
  | { type: "result"; rows: Row[]; reason: StopReason; savedId?: string; saveFailed?: boolean }
  | { type: "error"; reason: Failure };
