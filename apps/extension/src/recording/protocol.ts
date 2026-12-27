import * as z from "zod/mini";
import { detailed, type Field, type Row } from "./timeline";

export const RECORDING_PORT = "sidesloth-recording";
export const recordingFields = z.array(z.enum(detailed)).check(
  z.maxLength(detailed.length),
  z.refine((list) => new Set(list).size === list.length),
);

/** One panel connection owns one offer and, if confirmed, one recording. */
export type Command =
  | { type: "inspect"; windowId: number; conversationId?: string }
  | { type: "start"; fields: Field[]; reload: boolean }
  | { type: "stop" | "discard" };

export type Failure = "unavailable" | "permission" | "changed" | "busy" | "interrupted";
// Older recordings can still carry the "sensitive" stop reason.
export type StopReason =
  "stopped" | "limit" | "timeout" | "sensitive" | "changed" | "revoked" | "interrupted";
export type Update =
  | {
      type: "ready";
      origin: string;
      reloadAllowed: boolean;
      token: string;
      tabId: number;
      documentId: string;
    }
  | { type: "preparing" }
  | { type: "live"; count: number; origin: string; switching: boolean }
  | { type: "result"; rows: Row[]; reason: StopReason; savedId?: string; saveFailed?: boolean }
  | { type: "error"; reason: Failure };
