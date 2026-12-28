import type { ChatMetadata, ChatPart } from "@sidesloth/core";
import { defineExtensionMessaging } from "@webext-core/messaging";
import * as z from "zod/mini";
import { recordingFields } from "../recording/protocol";
import { videoHandoffSchema } from "../video/handoff";
import { messageSchema, metadataSchema, partSchema, turnSchema } from "./chat-schema";

const id = z.string().check(z.minLength(1));
const answer = { id, answerId: id };
const share = z.strictObject({
  id,
  recipient: id,
  indices: z.array(z.int().check(z.minimum(0), z.maximum(499))).check(
    z.minLength(1),
    z.maxLength(20),
    z.refine((list) => new Set(list).size === list.length),
  ),
});
const capture = z.strictObject({
  token: id,
  fields: recordingFields,
  reload: z.boolean(),
  recipient: id,
});
export type Share = z.infer<typeof share>;
export type CaptureRequest = z.infer<typeof capture>;
const recording = z.object({
  ...answer,
  runId: id,
  origin: z.url(),
  tabId: z.int(),
  fields: recordingFields,
  paused: z.boolean(),
  switching: z.optional(z.boolean()),
});
export const commandSchema = z.discriminatedUnion("type", [
  z
    .strictObject({
      type: z.literal("send"),
      id,
      message: messageSchema,
      markdownRecipient: z.optional(id),
      share: z.optional(share),
      video: z.optional(z.strictObject({ ref: videoHandoffSchema, recipient: id })),
      capture: z.optional(capture),
      network: z.optional(z.uuid()),
      networkProof: z.optional(z.uuid()),
    })
    .check(
      z.refine(
        ({ network, networkProof, share, capture, message }) =>
          (!network && !networkProof) ||
          (!!network &&
            !share &&
            !capture &&
            message.role === "user" &&
            "windowId" in message.metadata &&
            (!message.metadata.kind || message.metadata.kind === "question") &&
            !message.parts.some((part) => part.type === "data-recording")),
      ),
    ),
  z.strictObject({ type: z.literal("stop"), ...answer, runId: id }),
  z.strictObject({
    type: z.literal("decide"),
    ...answer,
    approvalId: id,
    approved: z.boolean(),
    capture: z.optional(capture),
    /** Not approved, because the reader has done it by hand. */
    self: z.optional(z.boolean()),
  }),
  z.strictObject({ type: z.literal("resume"), ...answer, windowId: z.int() }),
  z.strictObject({ type: z.literal("delete"), id }),
  z.strictObject({ type: z.literal("clear") }),
  z.strictObject({ type: z.literal("clear-recordings") }),
  z.strictObject({ type: z.literal("delete-recording"), id }),
  z.strictObject({ type: z.literal("running") }),
]);
export const replySchema = z.union([
  z.object({
    ok: z.literal(true),
    turn: z.optional(turnSchema),
    running: z.optional(z.array(id)),
    recordings: z.optional(z.array(recording)),
  }),
  z.object({
    ok: z.literal(false),
    reason: z.enum([
      "busy",
      "failed",
      "no-provider",
      "settings-unreadable",
      "video-changed",
      "markdown-recipient",
    ]),
  }),
]);
export type Command = z.infer<typeof commandSchema>;
export type Reply = z.infer<typeof replySchema>;

interface Protocol {
  targetChanged(windowId: number): void;
  chat(command: Command): Reply;
}
export const { sendMessage, onMessage } = defineExtensionMessaging<Protocol>();

/** Text added from a page's context menu waits here, one per window, until its panel takes it. */
export const inboxKey = (windowId: number) => `panel:excerpt:${windowId}`;
export const inboxSchema = z.object({
  at: z.number(),
  tabId: z.int(),
  url: z.url(),
  title: z.string(),
  /** Empty when the text was in an editable field, which is refused. */
  text: z.string(),
});
export type InboxExcerpt = z.infer<typeof inboxSchema>;

const progress = z.object({ done: z.int(), total: z.int() });
const index = z.int().check(z.nonnegative());
export type Change =
  | { type: "text"; index: number; text: string }
  | { type: "part"; index: number; part: ChatPart }
  | { type: "metadata"; metadata: ChatMetadata }
  | { type: "progress"; progress: Progress }
  | { type: "truncate"; length: number };
const patch: z.ZodMiniType<Change> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), index, text: z.string() }),
  z.object({ type: z.literal("part"), index, part: partSchema }),
  z.object({ type: z.literal("metadata"), metadata: metadataSchema }),
  z.object({ type: z.literal("progress"), progress }),
  z.object({ type: z.literal("truncate"), length: index }),
]);
export const attachSchema = z.object({ type: z.literal("attach"), id });
export const eventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("snapshot"),
    answer: messageSchema,
    seq: index,
    progress: z.nullable(progress),
  }),
  z.object({ type: z.literal("patch"), runId: id, seq: index, changes: z.array(patch) }),
  z.object({ type: z.literal("idle") }),
  z.object({ type: z.literal("end") }),
]);
export const changeSchema = z.union([
  z.object({ id, status: z.string(), updatedAt: z.number() }),
  z.object({ deleted: id }),
  z.object({ cleared: z.literal(true) }),
  z.object({ recordings: z.literal(true) }),
]);
export type Progress = z.infer<typeof progress>;
export type ChatEvent = z.infer<typeof eventSchema>;
export type ChangeNotice = z.infer<typeof changeSchema>;
