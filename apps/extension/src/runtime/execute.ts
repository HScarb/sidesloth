import {
  type Attachment,
  ask,
  type ChatMessage,
  type ChatPart,
  excerptsOf,
  filesOf,
  fitsAgent,
  fitsQuestion,
  historyOf,
  loadFiles,
  type PageError,
  type PageRef,
  runAgent,
  type SkippedPage,
  summarize,
  type TurnState,
} from "@sidesloth/core";
import {
  contextWindowOf,
  createLlm,
  imageSupport,
  pdfSupport,
  providerOrigins,
  type Target,
} from "@sidesloth/llm";
import { browser } from "wxt/browser";
import { createAgentTabs } from "../platform/agent-tabs";
import { createGuardedFetch } from "../platform/guarded-fetch";
import { loadTab, matchesPage, read, type Snapshot, site } from "../platform/page-access";
import { loadPreferences, outputLang } from "../platform/preferences";
import { loadProviders } from "../platform/settings";
import { readVideoIntro } from "../platform/video-intro";
import { resolveVideoHandoff } from "../video/handoff";
import type { Execution } from "./runtime";

export const sourceOf = (target: Target) => ({
  provider: target.provider.id,
  model: target.model.id,
  protocol: target.protocol,
});

/** The provider's saved addresses at the moment of each request: edits and removals apply at once. */
async function savedOrigins(providerId: string) {
  const read = await loadProviders();
  const provider = read.status === "ok" && read.value.providers.find((p) => p.id === providerId);
  return provider ? providerOrigins(provider) : [];
}

async function readReference(
  page: PageRef,
  windowId: number,
  job: Execution,
): Promise<Snapshot | PageError> {
  const { signal } = job;
  const origin = site(page.url);
  if (!origin) return "no-access";
  job.onRead(origin);
  const loaded = await loadTab(page, windowId, signal);
  if (loaded !== "ready") return loaded;
  const current = () => browser.tabs.get(page.tabId).catch(() => undefined);
  if (signal.aborted || !matchesPage(await current(), windowId, page)) return "changed";
  const result = await read(page, signal);
  if (!result.ok)
    return result.reason === "navigated" || result.reason === "cancelled"
      ? "changed"
      : result.reason;
  if (
    job.video?.tabId === page.tabId &&
    (result.snapshot.documentId !== job.video.documentId || !result.snapshot.doc.chunks[0]?.time)
  )
    return "changed";
  return matchesPage(await current(), windowId, page) ? result.snapshot : "changed";
}

const base64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

async function readFile(file: Attachment, job: Pick<Execution, "file">): Promise<string | null> {
  const blob = await job.file(file.id);
  if (!blob) return null;
  return file.kind === "text" ? blob.text() : base64(blob);
}

const readableBy =
  ({ model }: Target) =>
  ({ kind }: Attachment) =>
    kind === "text" || (kind === "image" ? imageSupport : pdfSupport)(model) !== false;

/** Freeze the same attachments and instructions used by the preflight and the actual call. */
export async function prepareInput(job: Pick<Execution, "messages" | "target" | "file">) {
  const preferences = await loadPreferences();
  const files = await loadFiles(
    job.messages,
    (file) => readFile(file, job),
    readableBy(job.target),
  );
  return {
    files,
    outputLang: outputLang(preferences),
    instructions: preferences.systemPrompt,
    contextTokens: contextWindowOf(job.target.model) ?? undefined,
  };
}

export type Prepared = Awaited<ReturnType<typeof prepareInput>>;

function questionInput(messages: ChatMessage[], user: ChatMessage, input: Prepared) {
  return {
    question: user.parts.find((part) => part.type === "text")?.text ?? "",
    excerpts: excerptsOf(user),
    attachments: filesOf(user),
    files: input.files,
    history: historyOf(messages.slice(0, -2), input.outputLang.tag),
  };
}

export function fitsNetwork(
  messages: ChatMessage[],
  target: Target,
  input: Prepared,
  evidence: string,
  videoSummary?: string,
) {
  const user = messages.at(-2);
  if (!user) return false;
  const available = user.parts.some((p) => p.type === "data-page");
  return user.metadata.mode === "agent"
    ? fitsAgent(
        {
          ...input,
          messages,
          source: sourceOf(target),
          recording: { active: false, available },
          videoSummary,
        },
        evidence,
      )
    : fitsQuestion(
        { ...questionInput(messages, user, input), evidence, videoSummary },
        input,
        available,
      );
}

/** A model gateway that can only reach the provider's saved addresses. */
export const guardedLlm = (target: Target) =>
  createLlm(target, { fetch: createGuardedFetch(() => savedOrigins(target.provider.id)) });

export async function execute(job: Execution): Promise<TurnState> {
  const { messages, target, signal, update, onRead } = job;
  const user = messages.at(-2);
  if (!user || !("windowId" in user.metadata)) throw Error("Missing question");
  const { windowId, mode, kind } = user.metadata;
  const llm = guardedLlm(target);
  const input = job.oneShot ?? (await prepareInput(job));
  const { files, ...preferences } = input;
  const opts = { ...preferences, signal };
  const pages = user.parts.flatMap((part) => (part.type === "data-page" ? [part.data] : []));
  const results =
    mode === "agent"
      ? []
      : await Promise.all(pages.map((page) => readReference(page, windowId, job)));
  if (signal.aborted) return { status: "stopped" };
  // Reading files or captions can take several seconds. Do not pair a new document with an old result.
  const video = job.video && (await resolveVideoHandoff(job.video, windowId));
  if (job.video && !video) return { status: "failed", kind: "error", pageError: "changed" };
  if (signal.aborted) return { status: "stopped" };
  const context = { videoSummary: video?.text, oneShot: !!job.oneShot };
  if (mode === "agent") {
    const tabs = createAgentTabs(windowId, signal, onRead, job.beforeAction);
    return runAgent({
      messages,
      llm,
      tabs,
      files,
      update,
      evidence: job.evidence,
      ...context,
      recording: {
        active: !!job.beforeAction,
        available: user.parts.some((p) => p.type === "data-page"),
      },
      source: sourceOf(target),
      ...opts,
    });
  }

  const skippedPages: SkippedPage[] = [];
  const docs = [];
  const origins: (PageRef & { documentId: string })[] = [];
  for (const [index, page] of pages.entries()) {
    const result = results[index];
    if (!result) throw Error("Missing page result");
    if (typeof result === "string") {
      skippedPages.push({ tabId: page.tabId, title: page.title || page.url, error: result });
    } else {
      docs.push(result.doc);
      const origin = { ...page, documentId: result.documentId };
      for (const _chunk of result.doc.chunks) origins.push(origin);
    }
  }
  const evidence = job.evidence?.();
  if (
    !docs.length &&
    !user.parts.some((part) => part.type === "data-excerpt" || part.type === "data-file") &&
    !evidence &&
    !video &&
    skippedPages[0]
  )
    return { status: "failed", kind: "error", pageError: skippedPages[0].error };
  let intro: string | undefined;
  const origin = origins[0];
  if (kind === "summary" && docs[0]?.chunks[0]?.time && origin) {
    const text = await readVideoIntro(origin.tabId, origin.documentId, origin.url, signal);
    const current = await browser.tabs.get(origin.tabId).catch(() => undefined);
    if (signal.aborted) return { status: "stopped" };
    if (text === null || !matchesPage(current, windowId, origin))
      return { status: "failed", kind: "error", pageError: "changed" };
    intro = text;
  }
  const partial = skippedPages.length ? { skippedPages } : {};
  const flow =
    kind === "summary" && docs[0]
      ? summarize(docs[0], llm, opts, intro)
      : ask({ ...questionInput(messages, user, input), ...context, evidence, docs }, llm, opts);
  let sources: ChatPart[] = [];
  let thought: Extract<ChatPart, { type: "reasoning" }> | undefined;
  let text = "";
  const parts = () => {
    const result = [...sources];
    if (thought) result.push(thought);
    if (text) result.push({ type: "text", text });
    return result;
  };
  for await (const event of flow) {
    if (signal.aborted) return { status: "stopped" };
    switch (event.type) {
      case "progress":
        job.progress({ done: event.done, total: event.total });
        break;
      case "sources": {
        if (!docs.length) break;
        sources = [
          {
            type: "data-sources",
            data: event.sources.map((source) => {
              const origin = origins[source.label - 1];
              if (!origin) throw Error("Unknown citation");
              return { ...source, ...origin };
            }),
          },
        ];
        await update(sources, [], false);
        break;
      }
      case "reasoning":
        thought = {
          type: "reasoning",
          text: (thought?.text ?? "") + event.text,
          state: text ? "done" : "streaming",
        };
        await update(parts(), [], false);
        break;
      case "text":
        if (thought?.state === "streaming") thought = { ...thought, state: "done" };
        text += event.text;
        await update(parts(), [], false);
        break;
      case "end":
        if (thought?.state === "streaming") thought = { ...thought, state: "done" };
        await update(parts(), [...event.calls], false);
        if (event.outcome === "cancelled") return { status: "stopped" };
        if (event.outcome === "failed")
          return { status: "failed", kind: "error", error: event.error ?? undefined, ...partial };
        if (event.finish === "length" || event.finish === "content-filter")
          return { status: "failed", kind: "cut-off", ...partial };
        if (text.trim()) return { status: "done", ...partial };
    }
  }
  return { status: "failed", kind: "error", ...partial };
}
