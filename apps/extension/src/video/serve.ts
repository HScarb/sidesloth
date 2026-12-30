// The background side of the box: checks who asks, reads the captions, streams
// the summary back and keeps finished ones.
import { matchVideo, toVideoDoc, type VideoRef, videoKey, xRoute } from "@sidesloth/adapters";
import { type OutputLang, summarize } from "@sidesloth/core";
import { linkTimes } from "@sidesloth/core/video";
import { contextWindowOf, displayName, type Llm, type Target } from "@sidesloth/llm";
import { type Browser, browser } from "wxt/browser";
import * as z from "zod/mini";
import type { readCaptions } from "../platform/captions";
import { loadPreferences, outputLang } from "../platform/preferences";
import type { TargetRead } from "../platform/settings";
import { readVideoIntro } from "../platform/video-intro";
import { errorDetail, finishDetail } from "../ui/errors";
import { loadMessages } from "../ui/i18n";
import { type VideoHandoff, videoInboxKey, videoSelectionSchema } from "./handoff";
import type { VideoEvent, VideoRequest } from "./protocol";
import { findSummary, loadVideoSettings, saveSummary, updateVideoSettings } from "./storage";
import { takeX, xStartSchema } from "./x-serve";

const LONG_SECONDS = 2 * 60 * 60;
/** Chrome stops an idle background after 30 seconds, also while a model is thinking. */
const PING_MS = 20_000;
/** A page learns of its new address slightly before the browser's tab list does. */
const SETTLE_MS = 1500;

const requestSchema: z.ZodMiniType<VideoRequest> = z.discriminatedUnion("type", [
  xStartSchema,
  z.object({ type: z.literal("start"), mode: z.enum(["auto", "user", "fresh"]), key: z.string() }),
  z.object({ type: z.literal("auto"), value: z.boolean() }),
  z.object({ type: z.literal("show"), value: z.boolean() }),
  z.object({ type: z.literal("messages") }),
  z.object({ type: z.literal("options") }),
  z.object({ type: z.literal("panel"), handoff: z.optional(videoSelectionSchema) }),
]);

type Services = {
  captions: typeof readCaptions;
  target(): Promise<TargetRead>;
  llm(target: Target): Llm;
  openOptions(): Promise<void>;
  openPanel(tab: Browser.tabs.Tab): Promise<void>;
};
type Start = Extract<VideoRequest, { type: "start" }>["mode"];
type Run = {
  signal: AbortSignal;
  post(event: VideoEvent): void;
};
type Job = Run & { tabId: number; mode: Start } & (
    | { video: VideoRef; url: string }
    | NonNullable<Awaited<ReturnType<typeof takeX>>>
  );

/** The tab's address now, not one a message claims. */
async function playing(tabId: number) {
  const url = (await browser.tabs.get(tabId).catch(() => undefined))?.url ?? "";
  const video = matchVideo(url);
  return video && { url, video };
}

async function waitFor(tabId: number, key: string, signal: AbortSignal) {
  for (const end = Date.now() + SETTLE_MS; !signal.aborted; ) {
    const page = await playing(tabId);
    if (page && videoKey(page.video) === key) return page;
    if (Date.now() >= end) return null;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

async function start(job: Job, services: Services) {
  const { mode, post, signal } = job;
  const key = "video" in job ? videoKey(job.video) : job.key;
  const settings = await loadVideoSettings();
  if ("video" in job) {
    if (!settings[job.video.site]) return post({ type: "hidden" });
    post({ type: "ready", auto: settings.auto });
  } else if (!settings.x) return post({ type: "hidden" });
  const lang = outputLang(await loadPreferences());
  const saved = mode === "fresh" ? undefined : await findSummary(key);
  // One in another language is written again; those from before languages were kept still count.
  if (saved && (saved.lang ?? lang.tag) === lang.tag) {
    if ("current" in job && !(await job.current()))
      return post({ type: "failed", reason: "changed" });
    post({ type: "text", text: saved.text });
    return post({ type: "done", model: saved.model, cached: true, revision: saved.revision });
  }
  if (mode === "auto" && !settings.auto) return post({ type: "manual", reason: "off" });
  if (signal.aborted) return;
  const read = await services.target();
  if (read.status !== "ok") return post({ type: "failed", reason: "settings-unreadable" });
  if (!read.target) return post({ type: "failed", reason: "no-provider" });
  if ("doc" in job) {
    if (!(await job.current()) || signal.aborted)
      return post({ type: "failed", reason: "changed" });
    return write(job, key, job.doc, lang, read.target, services.llm(read.target));
  }

  const { result, documentId } = await services.captions(job.tabId);
  if (signal.aborted) return;
  if (!result.ok) return post({ type: "failed", reason: result.reason });
  const current = await playing(job.tabId);
  if (signal.aborted) return;
  if (!documentId || !current || videoKey(current.video) !== key)
    return post({ type: "failed", reason: "changed" });
  const { captions } = result;
  if (mode === "auto") {
    if (captions.isPrivate) return post({ type: "manual", reason: "private" });
    if ((captions.cues.at(-1)?.end ?? 0) > LONG_SECONDS)
      return post({ type: "manual", reason: "long" });
  }
  const intro = await readVideoIntro(job.tabId, documentId, job.url, signal);
  if (signal.aborted) return;
  const now = await playing(job.tabId);
  if (signal.aborted) return;
  if (intro === null || !now || videoKey(now.video) !== key)
    return post({ type: "failed", reason: "changed" });
  await write(
    job,
    key,
    toVideoDoc(captions, job.url),
    lang,
    read.target,
    services.llm(read.target),
    intro,
  );
}

async function write(
  { post, signal }: Run,
  key: string,
  doc: ReturnType<typeof toVideoDoc>,
  lang: OutputLang,
  target: Target,
  llm: Llm,
  intro?: string,
) {
  const starts = doc.chunks.map((chunk) => chunk.time?.start);
  const model = displayName(target.model);
  let text = "";
  const flow = summarize(
    doc,
    llm,
    {
      signal,
      outputLang: lang,
      contextTokens: contextWindowOf(target.model) ?? undefined,
    },
    intro,
  );
  for await (const event of flow) {
    if (signal.aborted) return;
    if (event.type === "progress") post({ type: "progress", done: event.done, total: event.total });
    else if (event.type === "text") {
      const part = linkTimes(event.text, starts);
      text += part;
      post({ type: "text", text: part });
    } else if (event.type === "end") {
      if (event.outcome !== "success")
        return post({
          type: "failed",
          reason: event.error?.kind ?? "unknown",
          detail: event.error ? errorDetail(event.error) : undefined,
        });
      const last = event.calls.at(-1);
      const detail = last && finishDetail(last);
      if (event.finish === "length") return post({ type: "failed", reason: "cut-off", detail });
      if (event.finish === "content-filter")
        return post({ type: "failed", reason: "filtered", detail });
      if (!text.trim()) return post({ type: "failed", reason: "empty", detail });
      const revision = await saveSummary({ key, text, model, lang: lang.tag });
      post({ type: "done", model, cached: false, revision });
    }
  }
}

async function handle(
  request: VideoRequest,
  tabId: number,
  sender: Browser.runtime.MessageSender,
  signal: AbortSignal,
  post: (event: VideoEvent) => void,
  services: Services,
) {
  const url = sender.url ?? sender.tab?.url ?? "";
  if (
    request.type === "start-x" ||
    sender.origin === "https://x.com" ||
    url.startsWith("https://x.com/")
  ) {
    const { documentId } = sender;
    // Chrome can report the initial document URL after history.pushState.
    // Use it for the origin only. takeX also checks the live top document.
    if (
      !documentId ||
      !url.startsWith("https://x.com/") ||
      (sender.origin !== undefined && sender.origin !== "https://x.com")
    )
      return;
    if (request.type !== "start-x" && request.type !== "messages" && request.type !== "options")
      return;
    if (!(await loadVideoSettings()).x) return post({ type: "hidden" });
    if (signal.aborted) return;
    if (request.type === "options") return services.openOptions();
    if (request.type === "start-x") {
      const route = xRoute((await browser.tabs.get(tabId)).url ?? "");
      if (!route || signal.aborted) return post({ type: "failed", reason: "changed" });
      const selection = await takeX(request, tabId, documentId, route, signal);
      if (signal.aborted) return;
      if (!selection) return post({ type: "failed", reason: "changed" });
      return start({ ...selection, tabId, mode: request.mode, signal, post }, services);
    }
  }
  if (request.type === "panel") {
    if (!sender.tab) return;
    // Chrome needs the original click. Open before any await, even for an expired selection.
    const opening = services.openPanel(sender.tab);
    const at = Date.now();
    await opening;
    if (!request.handoff) return;
    const ref: VideoHandoff = {
      ...request.handoff,
      at,
      tabId,
      documentId: sender.documentId ?? "",
    };
    // Keep the original binding on failure so the receiving panel can report a stale selection.
    return browser.storage.session.set({ [videoInboxKey(sender.tab.windowId)]: ref });
  }
  if (request.type === "messages") {
    const { uiLanguage } = await loadPreferences();
    return post({ type: "messages", messages: await loadMessages(uiLanguage) });
  }
  if (request.type === "start") {
    const page = await waitFor(tabId, request.key, signal);
    if (!page) return post({ type: "failed", reason: "changed" });
    return start({ ...page, tabId, mode: request.mode, signal, post }, services);
  }
  const page = await playing(tabId);
  if (!page) return;
  switch (request.type) {
    case "auto":
      return updateVideoSettings({ auto: request.value });
    case "show":
      return updateVideoSettings({ [page.video.site]: request.value });
    case "options":
      return services.openOptions();
  }
}

const xRuns = new Map<string, () => void>();

/** Disabling X, revoking access and clearing data also stop pending claims. */
export function abortXVideos(): void {
  for (const close of xRuns.values()) close();
}

/** Takes one request from a box and closes the port when it is answered. */
export function serveVideo(port: Browser.runtime.Port, services: Services) {
  const { sender } = port;
  const tabId = sender?.tab?.id;
  if (sender?.id !== browser.runtime.id || sender.frameId !== 0 || tabId === undefined)
    return port.disconnect();
  const abort = new AbortController();
  const ping = setInterval(() => void browser.runtime.getPlatformInfo(), PING_MS);
  let run: string | undefined;
  const stop = () => {
    clearInterval(ping);
    if (run) xRuns.delete(run);
    run = undefined;
    abort.abort();
  };
  const close = () => {
    if (abort.signal.aborted) return;
    stop();
    port.disconnect();
  };
  port.onDisconnect.addListener(stop);
  const receive = (message: unknown) => {
    port.onMessage.removeListener(receive);
    const post = (event: VideoEvent) => {
      if (!abort.signal.aborted) port.postMessage(event);
    };
    const request = requestSchema.safeParse(message).data;
    if (!request) return close();
    if (request.type === "start-x" && sender.documentId) {
      run = `${tabId}:${sender.documentId}`;
      xRuns.get(run)?.();
      xRuns.set(run, close);
    }
    void handle(request, tabId, sender, abort.signal, post, services)
      .catch((error) =>
        post({
          type: "failed",
          reason: "unknown",
          detail: error instanceof Error ? error.message : String(error),
        }),
      )
      .finally(close);
  };
  port.onMessage.addListener(receive);
}
