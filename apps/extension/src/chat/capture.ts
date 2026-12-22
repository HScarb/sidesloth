import { startCapture } from "../platform/capture";
import type { CaptureTexts } from "../platform/capture-handler";
import type { TargetTab } from "../platform/page-access";
import { msg } from "../ui/i18n";
import type { createFiles } from "./files";
import type { ChatState } from "./types";

/** One screenshot at a time; the picture joins the message's files. */
export function createCapture(deps: {
  current(): TargetTab | null;
  windowId(): number | undefined;
  grant(): Promise<boolean>;
  files: ReturnType<typeof createFiles>;
  update(fields: Partial<ChatState>): void;
}) {
  let running: ReturnType<typeof startCapture> | undefined;

  function stop() {
    running?.cancel();
    running = undefined;
    deps.update({ capturing: false });
  }

  async function start() {
    stop();
    const tab = deps.current();
    // Stay in the click: asking for access must come before any other await.
    if (!(await deps.grant())) return;
    const windowId = deps.windowId();
    if (!tab?.url || deps.current()?.tabId !== tab.tabId || windowId === undefined) return;
    const texts: CaptureTexts = {
      hint: msg("capture_hint"),
      whole: msg("capture_whole"),
      cancel: msg("capture_cancel"),
    };
    const mine = startCapture(tab, windowId, texts);
    running = mine;
    deps.update({ capturing: true, error: null });
    try {
      const shot = await mine.result;
      if (running !== mine || !shot) return;
      const { image, crop, size } = shot;
      const name = msg("capture_name", String(size[0]), String(size[1]));
      void deps.files.add([
        {
          name,
          prepare: async (room) =>
            (await import("./prepare-file")).prepareImage(image, name, room, crop),
        },
      ]);
    } catch {
      if (running === mine) deps.update({ error: "capture-failed" });
    } finally {
      if (running === mine) stop();
    }
  }

  return { start, stop, whole: () => running?.whole() };
}
