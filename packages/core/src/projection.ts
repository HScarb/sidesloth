import { parseUrl } from "@sidesloth/actions/url";
import type { AssistantModelMessage, ModelMessage, ToolModelMessage, ToolUIPart } from "ai";
import { estimateTokens, MEDIA_TOKENS } from "./budget";
import type { ChatMessage, ChatPart, Excerpt, PageContext, Source, StateSource } from "./chat";
import { type Files, filesOf, withFiles } from "./files";
import { attribute, summaryRequest, videoQuestion, withExcerpts } from "./prompts";
import { actOutput, withoutPage } from "./tools/record";
import { changesPages, isToolType } from "./tools/table";
import type { Turn } from "./types";

function plain(text: string) {
  return text.replace(/\[\d+\]\(cite:\d+\)/g, "").trimEnd();
}

const isSummary = ({ metadata }: ChatMessage) => "kind" in metadata && metadata.kind === "summary";

/** A local command is neither a question nor permission to open an address. */
export function markdownTaskOf({ metadata }: ChatMessage) {
  if ("turn" in metadata) return metadata.markdownTask;
  const { kind } = metadata;
  return kind === "extract" || kind === "supplement" || kind === "digest" ? kind : undefined;
}

function messageText(message: ChatMessage) {
  if (isSummary(message)) return "总结此页";
  return message.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
}

export function excerptsOf(message: ChatMessage): Excerpt[] {
  return message.parts.flatMap((part) => (part.type === "data-excerpt" ? [part.data] : []));
}

/** lang is the tag summaries are written in, so that a summary reads as it was asked for. */
export function historyOf(messages: readonly ChatMessage[], lang: string): Turn[] {
  const history: Turn[] = [];
  for (const [i, answer] of messages.entries()) {
    const question = messages[i - 1];
    if (
      question?.role === "user" &&
      answer.role === "assistant" &&
      "turn" in answer.metadata &&
      answer.metadata.turn.status === "done" &&
      !markdownTaskOf(question) &&
      !markdownTaskOf(answer)
    ) {
      const asked = isSummary(question) ? summaryRequest(lang) : messageText(question);
      history.push({
        question: asked,
        excerpts: excerptsOf(question),
        attachments: filesOf(question),
        answer: plain(messageText(answer)),
      });
    }
  }
  return history;
}

export function isCall(part: { type: string }): part is ToolUIPart {
  return isToolType(part.type);
}

export function answered(part: ChatPart): boolean {
  return (
    isCall(part) &&
    (part.state === "output-available" ||
      part.state === "output-error" ||
      part.state === "output-denied")
  );
}

// A result checkpoint can contain siblings that have not run yet. Preserve
// that step when resuming, but never feed a half-written text step back.
export function completedParts(parts: ChatPart[], resume: boolean) {
  const start = Math.max(
    0,
    parts.findLastIndex((p) => p.type === "step-start"),
  );
  const last = parts.slice(start);
  if (last.some((p) => isCall(p) && (resume ? p.state !== "input-streaming" : !answered(p)))) {
    return resume
      ? parts.filter((p) => !isCall(p) || p.state !== "input-streaming")
      : parts.slice(0, start);
  }
  return last.some(answered) ? parts : parts.slice(0, start);
}

/**
 * The parts of an answer that is over. When it was stopped in the middle of an
 * action, that step stays: the model must know what was done to the page, and
 * that what was begun may have been done too.
 */
function closedParts(parts: ChatPart[]): ChatPart[] {
  const start = parts.findLastIndex((p) => p.type === "step-start");
  const last = parts.slice(Math.max(0, start));
  const records = new Map(
    last.flatMap((p) => (p.type === "data-act" ? [[p.data.toolCallId, p.data]] : [])),
  );
  if (!last.some((p) => isCall(p) && !answered(p) && records.has(p.toolCallId)))
    return completedParts(parts, false);
  return parts.flatMap((p): ChatPart[] => {
    if (!isCall(p) || answered(p)) return [p];
    if (p.state === "input-streaming") return [];
    const { type, toolCallId, input, callProviderMetadata } = p;
    const record = records.get(toolCallId);
    const output = record ? actOutput(record) : "Not run: the user stopped this answer.";
    return [
      {
        type,
        toolCallId,
        input,
        state: "output-available",
        output,
        ...(callProviderMetadata && { callProviderMetadata }),
      },
    ];
  });
}

const CLEARED = "Tool result cleared to save room. Read again if you need it.";
const isMark = (part: ChatPart) => part.type === "data-trimmed";

const sourcesOf = (parts: readonly ChatPart[]) =>
  parts.flatMap((part) => (part.type === "data-sources" ? part.data : []));

/**
 * The passages this conversation has numbered. An Agent answer's list starts
 * with the list of the one before it, so a number means one passage throughout.
 */
export function numbered(messages: readonly ChatMessage[]): Source[] {
  const last = messages.findLast(
    ({ metadata, parts }) => metadata.mode === "agent" && sourcesOf(parts).length,
  );
  return sourcesOf(last?.parts ?? []);
}

/** What the page tools remember, carried from answer to answer. */
export function pageContext(messages: readonly ChatMessage[]): PageContext {
  const all = messages.flatMap(({ parts }) =>
    parts.flatMap((p) => (p.type === "data-context" ? [p.data] : [])),
  );
  return all.at(-1) ?? { docs: [], sites: [], opened: [] };
}

const ADDRESS =
  /(?:https?:\/\/|\b(?:[a-z\d-]+\.)+[a-z]{2,}(?=[/:?#]|\b))[^\s<>"'`，。、；：！？（）()【】「」]*/gi;

/** Addresses in the reader's own words. Titles, selections and files are not theirs. */
export function typedAddresses(messages: readonly ChatMessage[]): Set<string> {
  const texts = messages.flatMap((m) =>
    m.role === "user" && !isSummary(m) && !markdownTaskOf(m) ? [messageText(m)] : [],
  );
  return new Set(
    texts.flatMap((text) =>
      [...text.matchAll(ADDRESS)].flatMap(([found]) => {
        const address = found.replace(/[.,;:!?]+$/, "");
        const url = /^https?:/i.test(address) ? address : `https://${address}`;
        return parseUrl(url)?.href ?? [];
      }),
    ),
  );
}

const sameSource = (a?: StateSource, b?: StateSource) =>
  !!a && !!b && a.provider === b.provider && a.model === b.model && a.protocol === b.protocol;

/** Removes reasoning and everything a provider attached for its own next request. */
export function stripProviderState(parts: ChatPart[]): ChatPart[] {
  return parts.flatMap((part): ChatPart[] => {
    if (part.type === "reasoning") return [];
    if (part.type === "text" && part.providerMetadata) {
      const { providerMetadata: _, ...rest } = part;
      return [rest];
    }
    if ("callProviderMetadata" in part && part.callProviderMetadata) {
      const { callProviderMetadata: _, ...rest } = part;
      return [rest as ChatPart];
    }
    return [part];
  });
}

/**
 * Project only the roles, text and tools we send. Source anchors stay local.
 * Earlier Agent answers go back as they were sent, so a provider's cache serves them.
 * Reasoning and provider state go back only to the model that wrote them, and
 * whole: a partial set is rejected (an OpenAI item id without its reasoning item).
 *
 * A data-trimmed part clears everything before it: what tools returned, and
 * reasoning with its provider state, which no longer fits what comes before
 * it. Only its place counts, so every later request clears the same and the
 * provider's cache holds until the next one is written.
 */
function project(
  messages: readonly ChatMessage[],
  parts: ChatPart[],
  source: StateSource | undefined,
  files: Files,
  videoSummary?: string,
) {
  const result: ModelMessage[] = [];
  const logs = messages.map((message, i) => (i === messages.length - 1 ? parts : message.parts));
  const marked = logs.findLastIndex((log) => log.some(isMark));
  const mark = logs[marked]?.findLastIndex(isMark) ?? -1;
  const numbers = numbered(messages);
  /** Reasoning or provider state of an earlier answer is in there: a provider may refuse it. */
  let replayed = false;
  for (const [index, message] of messages.entries()) {
    if (markdownTaskOf(message)) continue;
    if (message.role === "user") {
      const tags = message.parts
        .filter((part) => part.type === "data-page")
        .map(
          ({ data }) =>
            `<page tabId=${data.tabId} title=${attribute(data.title, 256)} url=${attribute(data.url, 2048)} />\n`,
        );
      result.push({
        role: "user",
        content: withFiles(
          tags.join(""),
          filesOf(message),
          files,
          withExcerpts(
            videoQuestion(
              messageText(message),
              index === messages.length - 2 ? videoSummary : undefined,
            ),
            excerptsOf(message),
          ),
        ),
      });
      continue;
    }
    const current = index === messages.length - 1;
    const status = "turn" in message.metadata ? message.metadata.turn.status : undefined;
    const isAgent = message.metadata.mode === "agent";
    const sameModel =
      isAgent && "turn" in message.metadata && sameSource(message.metadata.source, source);
    // Question answering numbers its own passages, and so did Agent answers saved before
    // numbering ran through the conversation: their numbers may mean another passage here.
    const isNumbered =
      isAgent &&
      sourcesOf(message.parts).every(({ label, snapshotId, chunkId }) => {
        const known = numbers[label - 1];
        return known?.snapshotId === snapshotId && known.chunkId === chunkId;
      });
    const visible = current
      ? parts
      : status === "done"
        ? message.parts
        : closedParts(message.parts);
    let content: Exclude<AssistantModelMessage["content"], string> = [];
    let results: ToolModelMessage["content"] = [];
    function flush() {
      if (content.length) result.push({ role: "assistant", content });
      if (results.length) result.push({ role: "tool", content: results });
      content = [];
      results = [];
    }
    for (const [at, p] of visible.entries()) {
      const cleared = index < marked || (index === marked && at < mark);
      const state = sameModel && !cleared;
      if (p.type === "step-start") flush();
      if (state && !current)
        replayed ||=
          p.type === "reasoning" ||
          (p.type === "text" && !!p.providerMetadata) ||
          (isCall(p) && !!p.callProviderMetadata);
      if (p.type === "reasoning" && state)
        content.push({ type: "reasoning", text: p.text, providerOptions: p.providerMetadata });
      if (p.type === "text") {
        const text = isNumbered ? p.text.replace(/\]\(cite:\d+\)/g, "]") : plain(p.text);
        const providerOptions = state ? p.providerMetadata : undefined;
        if (text) content.push({ type: "text", text, ...(providerOptions && { providerOptions }) });
      }
      if (!isCall(p) || !answered(p)) continue;
      const toolCallId = p.toolCallId;
      const toolName = p.type.slice(5);
      const providerOptions = state ? p.callProviderMetadata : undefined;
      content.push({
        type: "tool-call",
        toolCallId,
        toolName,
        input: p.input ?? {},
        ...(providerOptions && { providerOptions }),
      });
      if (p.state === "output-denied") {
        results.push({
          type: "tool-result",
          toolCallId,
          toolName,
          output: {
            type: "execution-denied",
            reason: p.approval.reason ?? "User denied this call. Do not retry.",
          },
        });
      } else {
        const raw =
          p.state === "output-available"
            ? String(p.output)
            : (p.state === "output-error" && p.errorText) || "Tool failed.";
        const value = cleared
          ? changesPages(p)
            ? withoutPage(raw)
            : `${CLEARED} ${raw.match(/^\[\d+\]/gm)?.join(" ") ?? ""}`
          : isNumbered
            ? raw
            : raw.replace(/^\[\d+\] */gm, "");
        results.push({
          type: "tool-result",
          toolCallId,
          toolName,
          output: { type: "text", value },
        });
      }
    }
    flush();
    if (!current && status === "stopped")
      result.push({ role: "assistant", content: "（用户停止了这个回答）" });
  }
  return { messages: result, replayed };
}

/** The messages for the next step, and about how many tokens they come to. */
export function contextFor(
  messages: readonly ChatMessage[],
  parts: ChatPart[],
  system: string,
  source?: StateSource,
  files: Files = new Map(),
  videoSummary?: string,
) {
  const context = project(messages, parts, source, files, videoSummary);
  return { ...context, size: messageTokens(system, context.messages) };
}

/** Count the projected text and attached media, not the bytes of base64. */
export function messageTokens(system: string, messages: readonly ModelMessage[]) {
  let media = 0;
  const text = JSON.stringify(messages, (_, value) => {
    if (value?.type !== "file") return value;
    media++;
    return undefined;
  });
  return estimateTokens(system) + estimateTokens(text) + media * MEDIA_TOKENS;
}
