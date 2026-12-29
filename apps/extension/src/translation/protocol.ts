import type { ModelRef } from "@sidesloth/llm/settings";
import type { MessageKey } from "../ui/i18n";

export const TRANSLATION_PORT = "sidesloth-translate";
export const REVOKE_TRANSLATION = "sidesloth-translation-revoked";
export const BATCH_SIZE = 6;
export const BATCH_CHARS = 1500;
export const MAX_PASSAGE = 6000;

/** No endpoint, header or credential ever goes to the page. */
export type Destination = { ref: ModelRef; language: string; stamp: string };
export type Start = { destination: Destination | null; error?: MessageKey };
export type Batch = Destination & { texts: string[] };
export type Reply = { texts: (string | null)[]; unchanged: number[] } | { error: MessageKey };

/** Only the worker invokes these, in the extension's isolated world. */
export type PageTranslation = {
  stop(): boolean;
  start(settings: Start): void;
  take(ticket: string): Batch | null;
};
