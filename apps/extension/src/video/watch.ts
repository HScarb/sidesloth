// Follows the page: a box for each video that is opened, gone when the reader
// moves on. Pages without a video only cost one navigation listener.
import { matchVideo, type VideoRef, videoKey } from "@sidesloth/adapters";
import { browser } from "wxt/browser";
import { errorMessage } from "../ui/errors";
import { type MessageKey, msg, setMessages } from "../ui/i18n";
import { type Box, type BoxAction, type BoxState, createBox } from "./box";
import {
  type ManualReason,
  VIDEO_PORT,
  type VideoEvent,
  type VideoFailure,
  type VideoRequest,
} from "./protocol";
import { followColumn, isDark, mainVideo, whenAdEnds, whenPlaced } from "./site";

type Mode = Extract<VideoRequest, { type: "start" }>["mode"];

const manualText: Record<ManualReason, MessageKey> = {
  off: "video_manual_off",
  private: "video_manual_private",
  long: "video_manual_long",
};
const manual = (reason: ManualReason): BoxState => ({
  at: "note",
  text: msg(manualText[reason]),
  action: { name: "start", label: msg("video_start") },
});

export function failure(reason: VideoFailure): Extract<BoxState, { at: "note" }> {
  const retry = { name: "retry" as const, label: msg("video_retry") };
  const settings = { name: "settings" as const, label: msg("video_settings") };
  switch (reason) {
    case "no-captions":
      return { at: "note", text: msg("video_no_captions") };
    case "login-required":
      return {
        at: "note",
        text: msg("video_login"),
        action: { ...retry, label: msg("video_read_again") },
      };
    case "ad":
      return { at: "note", text: msg("video_ad_long"), action: retry };
    case "changed":
    case "unavailable":
      return { at: "note", warn: true, text: msg("video_unavailable"), action: retry };
    case "cut-off":
      return { at: "note", warn: true, text: msg("answer_cut_off"), action: retry };
    case "filtered":
      return { at: "note", warn: true, text: msg("answer_filtered"), action: retry };
    case "empty":
      return { at: "note", warn: true, text: msg("answer_empty"), action: retry };
    case "no-provider":
    case "settings-unreadable":
    case "no-permission":
      return { at: "note", text: msg(errorMessage[reason]), action: settings };
    default:
      return { at: "note", warn: true, text: msg(errorMessage[reason]), action: retry };
  }
}

/** One request to the background. The returned function closes it early. */
export function ask(request: VideoRequest, receive: (event: VideoEvent) => void, lost: () => void) {
  let port: ReturnType<typeof browser.runtime.connect> | undefined;
  try {
    port = browser.runtime.connect({ name: VIDEO_PORT });
    port.onMessage.addListener(receive);
    port.onDisconnect.addListener(lost);
    port.postMessage(request);
  } catch {
    // The extension was updated or removed; this page still runs the old script.
    lost();
  }
  return () => port?.disconnect();
}

/** Without an answer the box speaks the browser's language. */
const fetchMessages = () =>
  new Promise<void>((resolve) => {
    const receive = (event: VideoEvent) => {
      if (event.type === "messages") setMessages(event.messages);
    };
    ask({ type: "messages" }, receive, resolve);
  });

/** The conversation behind one box. */
function createRun(video: VideoRef, box: Box, signal: AbortSignal) {
  // Read while the extension is there: an orphaned script gets no messages.
  const updated: BoxState = { at: "note", text: msg("video_updated") };
  let close: () => void = () => undefined;
  let run = 0;
  let mode: Mode = "auto";
  let layout: AbortController | undefined;
  const leavePage = () => {
    layout?.abort();
    layout = undefined;
  };

  const lost = () => (browser.runtime?.id ? box.set(interrupted()) : box.set(updated));
  const interrupted = (): BoxState => ({
    at: "note",
    warn: true,
    text: msg("video_interrupted"),
    action: { name: "retry", label: msg("video_retry") },
  });
  const tell = (request: VideoRequest) => {
    ask(
      request,
      () => undefined,
      () => {
        if (!browser.runtime?.id) box.set(updated);
      },
    );
  };

  async function afterAd(mine: number) {
    box.set({ at: "busy", label: msg("video_ad") });
    const isOver = await whenAdEnds(signal);
    if (mine !== run || signal.aborted) return;
    if (isOver) start(mode);
    else box.set(failure("ad"));
  }

  function receive(event: VideoEvent) {
    switch (event.type) {
      case "ready":
        return box.setAuto(event.auto);
      case "progress":
        return box.set({
          at: "busy",
          label: msg("video_groups", String(event.done), String(event.total)),
        });
      case "text":
        if (!box.hasText()) box.set({ at: "writing" });
        return box.add(event.text);
      case "done":
        run++;
        return box.set({
          at: "done",
          revision: event.revision,
          label: event.cached ? msg("video_saved", event.model) : event.model,
        });
      case "manual":
        run++;
        return box.set(manual(event.reason));
      case "hidden":
        run++;
        leavePage();
        return box.dispose();
      case "failed":
        if (event.reason === "ad") return void afterAd(++run);
        run++;
        return box.set({ ...failure(event.reason), detail: event.detail });
    }
  }

  function start(next: Mode) {
    close();
    if (!layout) {
      layout = new AbortController();
      followPage(video.site, box, AbortSignal.any([signal, layout.signal]));
    }
    mode = next;
    const mine = ++run;
    box.reset({ at: "busy", label: msg("video_reading") });
    close = ask(
      { type: "start", mode, key: videoKey(video) },
      (event) => {
        if (mine === run) receive(event);
      },
      () => {
        if (mine === run) lost();
      },
    );
  }

  function stop() {
    run++;
    close();
  }

  const actions: Record<BoxAction, () => void> = {
    start: () => start("user"),
    again: () => start("fresh"),
    retry: () => start(mode === "auto" ? "user" : mode),
    stop() {
      stop();
      box.set(box.hasText() ? { at: "done", label: msg("video_stopped") } : manual("off"));
    },
    auto() {
      box.setAuto(!box.isAuto());
      tell({ type: "auto", value: box.isAuto() });
    },
    hide() {
      stop();
      leavePage();
      tell({ type: "show", value: false });
      box.set({
        at: "note",
        text: msg("video_hidden"),
        action: { name: "undo", label: msg("video_undo") },
      });
    },
    undo() {
      // Starting before the setting is saved would find the site still hidden.
      const saved = () => signal.aborted || start("auto");
      ask({ type: "show", value: true }, () => undefined, saved);
    },
    settings: () => tell({ type: "options" }),
  };
  const panel = (revision?: string, chapterIndex?: number) => {
    if (signal.aborted) return;
    const handoff = revision ? { key: videoKey(video), revision, chapterIndex } : undefined;
    tell({ type: "panel", handoff });
  };
  return { start, stop, panel, act: (name: BoxAction) => actions[name]() };
}

const whenVisible = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (document.visibilityState === "visible") return resolve();
    const check = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", check);
      resolve();
    };
    document.addEventListener("visibilitychange", check, { signal });
  });

/** Keeps the box in its place, in the page's colours and in step with the player. */
function followPage(site: VideoRef["site"], box: Box, signal: AbortSignal) {
  const colour = () => box.setDark(isDark(box.host));
  colour();
  const look = new MutationObserver(colour);
  for (const node of [document.documentElement, document.body])
    look.observe(node, { attributes: true });
  signal.addEventListener("abort", () => look.disconnect());
  const listen = { signal };
  followColumn(site, box.host, signal);
  // Media events do not bubble; capturing them also survives a replaced player.
  document.addEventListener(
    "timeupdate",
    (event) => {
      const video = mainVideo();
      if (event.target === video && document.visibilityState === "visible")
        box.playing(video?.currentTime ?? 0);
    },
    { capture: true, signal },
  );
  document.addEventListener(
    "click",
    (event) => {
      if (event.target !== box.host) box.closeMenu();
    },
    listen,
  );
}

async function show(video: VideoRef, signal: AbortSignal) {
  await whenVisible(signal);
  if (signal.aborted) return;
  await fetchMessages();
  if (signal.aborted) return;
  const box: Box = createBox(video.site, {
    act: (name) => run.act(name),
    ask: (revision, index) => run.panel(revision, index),
    seek(seconds) {
      const player = mainVideo();
      if (player) player.currentTime = seconds;
    },
  });
  const run = createRun(video, box, signal);
  signal.addEventListener("abort", () => {
    run.stop();
    box.dispose();
  });
  if (!(await whenPlaced(video.site, box.host, signal)) || signal.aborted) return;
  run.start("auto");
}

const ENTRIES = 1000;

/** The captions script finds the player's requests in this record, which stops at 250 by itself. */
function keepRequests() {
  performance.setResourceTimingBufferSize(ENTRIES);
  performance.addEventListener("resourcetimingbufferfull", () => {
    const used = performance.getEntriesByType("resource").length;
    performance.setResourceTimingBufferSize(used + ENTRIES);
  });
}

export function watchVideos() {
  let current: { key: string; abort: AbortController } | undefined;
  let isKeeping = false;
  const check = () => {
    const video = matchVideo(location.href);
    const key = video ? videoKey(video) : undefined;
    if (key === current?.key) return;
    current?.abort.abort();
    current = undefined;
    if (!video || !key) return;
    if (!isKeeping) keepRequests();
    isKeeping = true;
    current = { key, abort: new AbortController() };
    void show(video, current.abort.signal);
  };
  navigation.addEventListener("currententrychange", check);
  check();
}
