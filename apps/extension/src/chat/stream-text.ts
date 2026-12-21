import type { ChatMessage } from "@sidesloth/core";
import { browser } from "wxt/browser";
import { eventSchema, type Progress } from "../platform/protocol";

export type Frames = {
  request: (callback: () => void) => number;
  cancel: (handle: number) => void;
};

const animationFrames: Frames = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle),
};

/** Detaching only closes the view. The background owns the run, including its final write. */
export function subscribe(
  id: string,
  answerId: string,
  runId: string,
  paint: (answer: ChatMessage, progress: Progress | null) => void,
  reload: () => void,
  frames: Frames = animationFrames,
) {
  let port: ReturnType<typeof browser.runtime.connect> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 100;
  let frame = 0;

  function close() {
    clearTimeout(retry);
    if (frame) frames.cancel(frame);
    frame = 0;
    const old = port;
    port = undefined;
    old?.disconnect();
  }

  function reconnect() {
    close();
    retry = setTimeout(connect, delay);
    delay = Math.min(delay * 2, 3000);
  }

  function connect() {
    let answer: ChatMessage | undefined;
    let progress: Progress | null = null;
    let seq = -1;
    const current = browser.runtime.connect({ name: "chat" });
    port = current;
    current.onDisconnect.addListener(() => {
      if (port === current) reconnect();
    });
    current.onMessage.addListener((value: unknown) => {
      if (port !== current) return;
      const parsed = eventSchema.safeParse(value);
      if (!parsed.success) return;
      const event = parsed.data;
      if (event.type === "snapshot") {
        const metadata = event.answer.metadata;
        // Another window can replace the run between our DB read and attach.
        if (event.answer.id !== answerId || !("runId" in metadata) || metadata.runId !== runId) {
          reload();
          return;
        }
        if (event.seq <= seq) return;
        delay = 100;
        answer = event.answer;
        progress = event.progress;
        seq = event.seq;
      } else if (event.type === "patch") {
        if (!answer || event.runId !== runId || event.seq <= seq) return;
        seq = event.seq;
        // The previous frame may still be visible. Never mutate its objects.
        const parts = answer.parts.slice();
        let metadata = answer.metadata;
        for (const change of event.changes) {
          switch (change.type) {
            case "text": {
              const part = parts[change.index];
              if (part?.type !== "text" && part?.type !== "reasoning") return reconnect();
              parts[change.index] = { ...part, text: part.text + change.text };
              break;
            }
            case "part":
              if (change.index > parts.length) return reconnect();
              parts[change.index] = change.part;
              break;
            case "truncate":
              parts.splice(change.length);
              break;
            case "metadata":
              metadata = change.metadata;
              break;
            case "progress":
              progress = change.progress;
              break;
          }
        }
        answer = { ...answer, metadata, parts };
      } else {
        // Both idle and end mean the database, not a pending frame, is authoritative.
        reload();
        return;
      }
      if (!frame) {
        frame = frames.request(() => {
          frame = 0;
          if (port === current && answer) paint(answer, progress);
        });
      }
    });
    try {
      current.postMessage({ type: "attach", id });
    } catch {
      reconnect();
    }
  }

  connect();
  return close;
}
