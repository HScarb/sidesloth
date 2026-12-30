import { readXTrack, type XSnapshot, type XVideo, xVideo } from "@sidesloth/adapters";
import { clock } from "@sidesloth/core/video";
import { type Browser, browser } from "wxt/browser";
import { msg } from "../ui/i18n";
import { createBox } from "./box";
import { el } from "./render";
import { ask, failure } from "./watch";

export function same(a: XVideo | null, b: XVideo) {
  return a?.postId === b.postId && a.mediaId === b.mediaId && a.url === b.url;
}

export const captionTracks = (video: HTMLVideoElement) =>
  [...video.textTracks].filter((track) => track.kind === "captions" || track.kind === "subtitles");

// The site can insert a track after loadedmetadata. Do not toggle CC or start playback.
async function trackFor(video: HTMLVideoElement, signal: AbortSignal) {
  if (!captionTracks(video).length && !signal.aborted) {
    await new Promise<void>((resolve) => {
      const ready = () => {
        clearTimeout(timer);
        video.textTracks.removeEventListener("addtrack", ready);
        signal.removeEventListener("abort", ready);
        resolve();
      };
      const timer = setTimeout(ready, 5000);
      signal.addEventListener("abort", ready);
      video.textTracks.addEventListener("addtrack", ready);
    });
  }
  const tracks = captionTracks(video);
  const showing = tracks.filter((track) => track.mode === "showing");
  return showing.length === 1 ? showing : tracks;
}

export type Player = { video: HTMLVideoElement; ref: XVideo };
export type Source = Pick<XSnapshot, "author" | "url" | "postId" | "mediaId" | "duration" | "lang">;

/** The selection outlives a recycled player. Only the one-shot receipt holds cues and DOM. */
export function createSelection(find: (ref: XVideo) => Player | undefined, refresh: () => void) {
  let selected: Source | undefined;
  let reading: AbortController | undefined;
  let running: AbortController | undefined;
  let ticket:
    | { id: string; video: HTMLVideoElement; track: TextTrack; data: XSnapshot }
    | undefined;
  const close = () => {
    reading?.abort();
    running?.abort();
    selected = undefined;
    box.dispose();
    refresh();
  };
  const original = el("a", { target: "_blank", rel: "noopener noreferrer" }, msg("video_x_open"));
  const status = el("span", { role: "status" });
  const info = el("div", { class: "x-info" }, status, original);
  const box = createBox("x", {
    act(action) {
      if (action === "settings")
        return void ask(
          { type: "options" },
          () => {},
          () => {},
        );
      if (action === "stop") {
        running?.abort();
        if (box.hasText()) box.set({ at: "done", label: msg("video_stopped") });
        else close();
        return;
      }
      const target = selected && find(selected);
      if (target) void choose(target, status, true);
      else status.textContent = msg("video_x_seek");
    },
    seek(seconds) {
      const target = selected && find(selected);
      if (!target) {
        status.textContent = msg("video_x_seek");
        return;
      }
      if (!Number.isFinite(seconds) || seconds < 0 || seconds > target.video.duration) return;
      target.video.scrollIntoView({ block: "center" });
      target.video.currentTime = seconds;
    },
  });
  const { host } = box;
  host.dataset.sideslothX = "card";
  const dismiss = el(
    "button",
    { type: "button", class: "icon", "aria-label": msg("options_close") },
    "×",
  );
  dismiss.onclick = (event) => {
    if (event.isTrusted) close();
  };
  box.head.append(dismiss);
  box.head.after(info);
  host.onkeydown = (e) => {
    if (e.isTrusted && e.key === "Escape") close();
  };
  const style = el(
    "style",
    {},
    `:host{margin:0!important}.x-info{display:flex;gap:6px;justify-content:space-between;padding:0 12px 6px;color:var(--muted);font-size:12px}.x-info a{color:inherit}.name{overflow:hidden;text-overflow:ellipsis}.card:has(.folded){height:auto}.head:has([data-label=video_unfold])+.x-info{display:none}.head{gap:5px}.head button:last-child{font-size:20px}`,
  );
  host.shadowRoot?.append(style);

  const take = (
    request: unknown,
    sender: Browser.runtime.MessageSender,
    respond: (value: unknown) => void,
  ) => {
    if (
      sender.id !== browser.runtime.id ||
      !ticket ||
      !request ||
      typeof request !== "object" ||
      !("type" in request) ||
      request.type !== "take-x" ||
      !("selectionId" in request) ||
      request.selectionId !== ticket.id
    )
      return;
    const { video, data, track } = ticket;
    ticket = undefined;
    respond(
      video.isConnected && same(xVideo(video), data) && captionTracks(video).includes(track)
        ? data
        : null,
    );
  };

  function start(video: HTMLVideoElement, track: TextTrack, data: XSnapshot, fresh: boolean) {
    running?.abort();
    const run = new AbortController();
    running = run;
    const { cues, ...source } = data;
    selected = source;
    box.title.textContent = `@${source.author} · ${clock(source.duration)}`;
    original.href = source.url;
    status.textContent = `${source.lang} · ${clock(cues[0]?.start ?? 0)}–${clock(cues.at(-1)?.end ?? 0)}`;
    box.reset({ at: "busy", label: msg("video_reading") });
    refresh();
    const selectionId = crypto.randomUUID();
    ticket = { id: selectionId, data, video, track };
    browser.runtime.onMessage.addListener(take);
    const finish = () => {
      if (run.signal.aborted) return;
      run.abort();
      running = undefined;
    };
    const disconnect = ask(
      {
        type: "start-x",
        mode: fresh ? "fresh" : "user",
        selectionId,
        postId: data.postId,
        mediaId: data.mediaId,
      },
      (event) => {
        if (run.signal.aborted) return;
        switch (event.type) {
          case "text":
            if (!box.hasText()) box.set({ at: "writing" });
            box.add(event.text);
            break;
          case "progress":
            box.set({
              at: "busy",
              label: msg("video_groups", String(event.done), String(event.total)),
            });
            break;
          case "done":
            box.set({
              at: "done",
              label: event.cached ? msg("video_saved", event.model) : event.model,
            });
            finish();
            break;
          case "hidden":
            close();
            break;
          case "failed":
            box.set({ ...failure(event.reason), detail: event.detail });
            finish();
        }
      },
      () => {
        if (run.signal.aborted) return;
        box.set({ ...failure("unavailable"), text: msg("video_interrupted") });
        finish();
      },
    );
    const cleanup = () => {
      ticket = undefined;
      browser.runtime.onMessage.removeListener(take);
      disconnect();
    };
    if (run.signal.aborted) cleanup();
    else run.signal.addEventListener("abort", cleanup, { once: true });
  }

  async function choose(
    { video, ref }: Player,
    note: HTMLElement,
    fresh = false,
    chosen?: TextTrack,
  ) {
    reading?.abort();
    if (!same(xVideo(video), ref) || !video.isConnected) return;
    if (selected && same(selected, ref) && !fresh) return box.expand();
    const controller = new AbortController();
    reading = controller;
    const { signal } = controller;
    const timeout = setTimeout(() => {
      controller.abort();
      note.textContent = msg(
        captionTracks(video).some((t) => t.cues?.length) ? "video_x_partial" : "video_x_cc",
      );
    }, 5000);
    const clear = () => {
      clearTimeout(timeout);
      note.textContent = "";
    };
    signal.addEventListener("abort", clear);
    note.textContent = msg("video_reading");
    const tracks = chosen ? [chosen] : await trackFor(video, signal);
    if (signal.aborted) return;
    if (tracks.length > 1) {
      clear();
      note.append(msg("video_x_track"));
      for (const track of tracks) {
        const button = el(
          "button",
          { type: "button" },
          track.language || track.label.slice(0, 30) || "und",
        );
        button.onclick = (e) => {
          if (e.isTrusted) void choose({ video, ref }, note, fresh, track);
        };
        note.append(button);
      }
      return;
    }
    const track = tracks[0];
    const data = track && (await readXTrack(video, track, signal).catch(() => null));
    if (signal.aborted) return;
    clear();
    if (!track || !data || !same(data, ref) || !same(xVideo(video), ref) || !video.isConnected) {
      note.textContent = msg(track?.cues?.length ? "video_x_partial" : "video_x_cc");
      return;
    }
    if (running && !running.signal.aborted && !confirm(`${msg("video_x_switch")} @${ref.author}?`))
      return;
    start(video, track, data, fresh);
  }
  return { box, choose, selected: () => selected, close };
}
