// Shared by IndexedDB and the wire protocol. Keep the SDK out of the panel's startup bundle.
import type {
  ActRecord,
  Attachment,
  ChatMessage,
  ChatMetadata,
  ChatPart,
  PageAction,
  PageContext,
  TurnState,
} from "@sidesloth/core";
import { MAX_FILE_BYTES, MAX_FILES } from "@sidesloth/core/budget";
import { TOOL_TYPES, type ToolType, validInput } from "@sidesloth/core/tools";
import type { CallRecord, LlmError } from "@sidesloth/llm";
import * as z from "zod/mini";
import { EXCERPT_CHARS, MAX_EXCERPTS } from "./excerpt-limits";

const id = z.string().check(z.minLength(1));
const count = z.int().check(z.nonnegative());
export const MAX_PAGES = 5;
const pageError = z.enum(["ad", "changed", "timeout", "no-access", "empty", "injection-failed"]);
const skippedPages = z.optional(
  z
    .array(z.object({ tabId: count, title: z.string(), error: pageError }))
    .check(z.maxLength(MAX_PAGES)),
);
const duration = z.number().check(z.nonnegative());
const errorSchema: z.ZodMiniType<LlmError> = z.object({
  kind: z.enum([
    "auth",
    "rate-limit",
    "timeout",
    "context-length",
    "bad-request",
    "server",
    "network",
    "no-permission",
    "unknown",
  ]),
  status: z.nullable(z.int()),
  retryAfterMs: z.nullable(duration),
  message: z.string(),
});
const callSchema: z.ZodMiniType<CallRecord> = z.object({
  model: z.string(),
  // Only in records saved when there were a main and a cheap model.
  tier: z.optional(z.enum(["main", "cheap"])),
  outcome: z.enum(["success", "failed", "cancelled"]),
  finish: z.nullable(z.enum(["stop", "length", "tool-calls", "content-filter", "other"])),
  usage: z.object({
    inputTokens: z.nullable(count),
    outputTokens: z.nullable(count),
    cachedInputTokens: z.nullable(count),
  }),
  firstTokenMs: z.nullable(duration),
  totalMs: duration,
  error: z.nullable(errorSchema),
});
export const turnSchema: z.ZodMiniType<TurnState> = z.discriminatedUnion("status", [
  z.object({
    status: z.enum(["running", "waiting", "done", "stopped", "interrupted"]),
    skippedPages,
  }),
  z.object({
    status: z.literal("failed"),
    kind: z.enum(["error", "cut-off", "full", "steps", "no-tools", "stuck"]),
    error: z.optional(errorSchema),
    pageError: z.optional(pageError),
    skippedPages,
  }),
]);

const common = { mode: z.enum(["qa", "agent"]), createdAt: count };
const markdownTask = z.enum(["extract", "supplement", "digest"]);
export const markdownRefSchema = z.strictObject({
  id,
  name: z.string().check(z.maxLength(255), z.regex(/^[^\\/:*?"<>|\r\n]+\.md$/u)),
  chars: count,
  sections: z.int().check(z.minimum(1), z.maximum(500)),
  kind: markdownTask,
  partial: z.optional(z.enum(["folded", "login", "truncated", "fallback"])),
  parentId: z.optional(id),
});
const userMetadata = z.strictObject({
  ...common,
  windowId: count,
  video: z.optional(z.strictObject({ key: id, start: z.optional(count) })),
  kind: z.optional(z.union([z.enum(["summary", "question"]), markdownTask])),
  markdown: z.optional(
    z.strictObject({
      id,
      recipient: z.string(),
      sections: z.optional(
        z.array(id).check(
          z.minLength(1),
          z.maxLength(12),
          z.refine((ids) => new Set(ids).size === ids.length),
        ),
      ),
    }),
  ),
});
const assistantMetadata = z.strictObject({
  ...common,
  markdownTask: z.optional(markdownTask),
  model: z.string(),
  calls: z.array(callSchema),
  updatedAt: count,
  work: z.optional(z.object({ activeMs: count, thoughts: z.array(count) })),
  runId: id,
  recordingId: z.optional(id),
  turn: turnSchema,
  source: z.optional(z.object({ provider: id, model: id, protocol: id })),
});
export const metadataSchema: z.ZodMiniType<ChatMetadata> = z.union([
  userMetadata,
  assistantMetadata,
]);

const page = { tabId: count, url: z.url(), title: z.string() };
const source = z.object({
  ...page,
  label: z.int().check(z.positive()),
  documentId: id,
  snapshotId: id,
  chunkId: id,
  anchor: z.object({ start: z.string(), end: z.string() }),
  excerpt: z.string(),
  // Absent in sources that are not a video's captions, and in older chats.
  time: z.optional(z.object({ start: duration, end: duration })),
});
const tab = z.object({
  ...page,
  // Chrome can withhold the URL of an unsupported tab.
  url: z.union([page.url, z.literal("")]),
  loaded: z.boolean(),
  access: z.enum(["granted", "needs-grant", "unsupported"]),
});
// What a provider attached for its own next request: signatures, item ids.
const providerMetadata = z.optional(z.record(z.string(), z.record(z.string(), z.json())));
const state = z.optional(z.enum(["streaming", "done"]));
const text = z.object({ type: z.literal("text"), text: z.string(), state });
const answerText = z.object({ ...text.shape, providerMetadata });
const reasoning = z.object({
  type: z.literal("reasoning"),
  text: z.string(),
  state,
  providerMetadata,
});
const dataId = z.optional(id);
const pagePart = z.object({ type: z.literal("data-page"), id: dataId, data: z.object(page) });
const excerptPart = z.object({
  type: z.literal("data-excerpt"),
  id: dataId,
  data: z.object({
    ...page,
    n: z.int().check(z.positive()),
    text: z.string().check(z.minLength(1)),
    documentId: z.nullable(id),
  }),
});
const attachment: z.ZodMiniType<Attachment> = z
  .object({
    id,
    kind: z.enum(["image", "pdf", "text"]),
    name: z.string().check(z.minLength(1), z.maxLength(255)),
    mediaType: z.string().check(z.regex(/^[\w.+-]+\/[\w.+-]+$/)),
    bytes: count,
    kept: z.optional(z.int().check(z.minimum(1), z.maximum(99))),
    markdownId: z.optional(id),
  })
  .check(z.refine((file) => !file.markdownId || file.kind === "text"));
const recordingPart = z.strictObject({
  type: z.literal("data-recording"),
  data: z.strictObject({ id }),
});
const filePart = z.object({ type: z.literal("data-file"), id: dataId, data: attachment });
const pageAction: z.ZodMiniType<PageAction> = z.object({
  do: z.string(),
  kind: z.nullable(z.enum(["submit", "delete", "write", "enter", "click"])),
  mine: z.nullable(z.enum(["secret", "pay", "grant", "upload", "bank"])),
  role: z.string(),
  name: z.string(),
  row: z.string(),
  to: z.string(),
  fields: z.array(z.tuple([z.string(), z.string()])),
  text: z.string(),
});
const asked = { ...page, toolCallId: id };
const approvalPart = z.object({
  type: z.literal("data-approval"),
  id: dataId,
  data: z.discriminatedUnion("reason", [
    z.object({ ...asked, reason: z.enum(["grant", "load"]) }),
    z.object({ ...asked, reason: z.literal("site"), sites: z.array(z.string()) }),
    z.object({ ...asked, reason: z.literal("url"), to: z.url() }),
    z.object({ ...asked, reason: z.literal("recording"), upgrade: z.boolean() }),
    z.object({ ...asked, reason: z.literal("write"), action: pageAction }),
  ]),
});
const context: z.ZodMiniType<PageContext> = z.object({
  docs: z.array(
    z.object({ ...page, letter: z.string().check(z.regex(/^[a-z]{1,2}$/)), documentId: id }),
  ),
  sites: z.array(z.string()),
  opened: z.array(count),
});
const act: z.ZodMiniType<ActRecord> = z.object({
  toolCallId: id,
  total: count,
  started: z.boolean(),
  steps: z.array(
    z.object({
      do: z.string(),
      ref: z.optional(z.string()),
      role: z.optional(z.string()),
      name: z.optional(z.string()),
      value: z.optional(z.string()),
      status: z.enum(["done", "failed", "unknown", "denied", "user"]),
      note: z.optional(z.string()),
      submitted: z.optional(z.literal(true)),
      confirmed: z.optional(z.literal(true)),
    }),
  ),
  changes: z.array(z.string()),
});
const answerPart = z.discriminatedUnion("type", [
  answerText,
  reasoning,
  z.object({ type: z.literal("step-start") }),
  z.object({ type: z.literal("data-trimmed"), data: z.null() }),
  z.object({ type: z.literal("data-markdown"), data: markdownRefSchema }),
  z.object({ type: z.literal("data-sources"), id: dataId, data: z.array(source) }),
  z.object({ type: z.literal("data-tabs"), id: dataId, data: z.array(tab) }),
  z.object({ type: z.literal("data-context"), id: dataId, data: context }),
  z.object({ type: z.literal("data-act"), id: dataId, data: act }),
  approvalPart,
]);

const approval = {
  id,
  descriptor: z.optional(z.unknown()),
  requestReason: z.optional(z.string()),
  isAutomatic: z.optional(z.boolean()),
  signature: z.optional(z.string()),
};
const decision = { ...approval, reason: z.optional(z.string()) };
const approved = z.optional(z.object({ ...decision, approved: z.literal(true) }));
const tool = {
  type: z.enum(TOOL_TYPES as [ToolType, ...ToolType[]]),
  toolCallId: id,
  title: z.optional(z.string()),
  // What each tool takes is in the one table; see the refinement below.
  input: z.json(),
  callProviderMetadata: providerMetadata,
};
const toolPart = z
  .discriminatedUnion("state", [
    z.object({
      ...tool,
      state: z.literal("input-streaming"),
      input: z.optional(z.json()),
      rawInput: z.optional(z.string()),
      inputEncoding: z.optional(z.enum(["json", "text"])),
    }),
    z.object({ ...tool, state: z.literal("input-available") }),
    z.object({
      ...tool,
      state: z.literal("approval-requested"),
      approval: z.object({ ...approval, approved: z.optional(z.never()) }),
    }),
    z.object({
      ...tool,
      state: z.literal("approval-responded"),
      approval: z.object({ ...decision, approved: z.boolean() }),
    }),
    z.object({
      ...tool,
      state: z.literal("output-available"),
      output: z.string().check(z.maxLength(16_000)),
      approval: approved,
    }),
    z.object({
      ...tool,
      state: z.literal("output-error"),
      input: z._default(z.json(), {}),
      errorText: z.string(),
      approval: approved,
    }),
    z.object({
      ...tool,
      state: z.literal("output-denied"),
      approval: z.object({ ...decision, approved: z.literal(false) }),
    }),
  ])
  .check(
    z.refine((part) => {
      // Partial and rejected arguments are display-only; neither is eligible for recovery.
      if (part.state === "input-streaming" || part.state === "output-error") return true;
      return validInput(part);
    }),
  );

export const partSchema: z.ZodMiniType<ChatPart> = z.union([
  answerPart,
  pagePart,
  excerptPart,
  filePart,
  recordingPart,
  toolPart,
]);
const userParts = z
  .array(z.discriminatedUnion("type", [text, pagePart, excerptPart, filePart, recordingPart]))
  .check(
    z.refine((parts) => {
      const recordings = parts.filter((part) => part.type === "data-recording").length;
      const pages = parts.filter((part) => part.type === "data-page").length;
      const excerpts = parts.flatMap((part) => (part.type === "data-excerpt" ? [part.data] : []));
      const files = parts.flatMap((part) => (part.type === "data-file" ? [part.data] : []));
      return (
        recordings <= 1 &&
        parts.length - pages - excerpts.length - files.length - recordings === 1 &&
        pages <= MAX_PAGES &&
        excerpts.length <= MAX_EXCERPTS &&
        new Set(excerpts.map(({ n }) => n)).size === excerpts.length &&
        excerpts.reduce((sum, { text }) => sum + text.length, 0) <= EXCERPT_CHARS &&
        files.length <= MAX_FILES &&
        new Set(files.map((file) => file.id)).size === files.length &&
        // The text files' own limit is in tokens; their size on disk does not count.
        files.reduce((sum, { kind, bytes }) => sum + (kind === "text" ? 0 : bytes), 0) <=
          MAX_FILE_BYTES
      );
    }),
  );
export const messageSchema: z.ZodMiniType<ChatMessage> = z.discriminatedUnion("role", [
  z.object({ id, role: z.literal("user"), metadata: userMetadata, parts: userParts }).check(
    z.refine(({ metadata: { kind, markdown, mode }, parts }) => {
      if (kind === "digest" || kind === "supplement")
        return (
          mode === "qa" &&
          parts.length === 1 &&
          !!markdown &&
          (kind === "digest") === !!markdown.sections
        );
      if (markdown) return false;
      return (
        (kind !== "summary" && kind !== "extract") ||
        (mode === "qa" && parts.length === 2 && parts.some((part) => part.type === "data-page"))
      );
    }),
  ),
  z.object({
    id,
    role: z.literal("assistant"),
    metadata: assistantMetadata,
    parts: z.array(z.union([answerPart, toolPart])),
  }),
]);
