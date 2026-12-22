// The panel's side of a screenshot: the reader picks an area on the page, then
// the browser takes the visible tab and only that area is kept.
import { browser } from "wxt/browser";
import * as z from "zod/mini";
import type { Crop } from "../chat/prepare-file";
import { CAPTURE_PORT, type CaptureTexts } from "./capture-handler";
import { matchesPage, type TargetTab } from "./page-access";
import type { Port } from "./port-listener";

const length = z.number().check(z.nonnegative());
const side = z.number().check(z.positive());
const areaSchema = z.nullable(
  z.object({
    x: length,
    y: length,
    width: side,
    height: side,
    viewport: z.tuple([side, side]),
  }),
);
export type Shot = { image: Blob; crop: Crop; size: [number, number] };

/** Another tab in front would be photographed in place of the one the reader chose from. */
async function inFront(tab: TargetTab, windowId: number) {
  const [active] = await browser.tabs.query({ active: true, windowId });
  return matchesPage(active, windowId, tab);
}

export function startCapture(tab: TargetTab, windowId: number, texts: CaptureTexts) {
  const picked = Promise.withResolvers<z.infer<typeof areaSchema>>();
  let port: Port | undefined;
  let done = false;
  let wantsAll = false;
  const cancel = () => picked.resolve(null);
  const activated = (info: { windowId: number }) => {
    if (info.windowId === windowId) cancel();
  };
  browser.tabs.onActivated.addListener(activated);

  async function connect() {
    const { tabId } = tab;
    const [main] = await browser.scripting.executeScript({
      target: { tabId },
      files: ["/capture.js"],
    });
    if (done) return;
    if (!main?.documentId) throw new Error("The page is gone");
    port = browser.tabs.connect(tabId, { name: CAPTURE_PORT, documentId: main.documentId });
    // Navigating away closes it.
    port.onDisconnect.addListener(cancel);
    port.onMessage.addListener((message: unknown) => {
      const area = areaSchema.safeParse(message);
      picked.resolve(area.success ? area.data : null);
    });
    port.postMessage(texts);
    if (wantsAll) port.postMessage("whole");
  }

  async function run(): Promise<Shot | null> {
    try {
      const failed = connect().then(() => picked.promise);
      const area = await Promise.race([picked.promise, failed]);
      if (!area || !(await inFront(tab, windowId))) return null;
      const url = await browser.tabs.captureVisibleTab(windowId, { format: "png" });
      if (!(await inFront(tab, windowId))) return null;
      const [across, down] = area.viewport;
      return {
        image: await (await fetch(url)).blob(),
        crop: {
          x: area.x / across,
          y: area.y / down,
          width: Math.min(area.width, across - area.x) / across,
          height: Math.min(area.height, down - area.y) / down,
        },
        size: [Math.round(area.width), Math.round(area.height)],
      };
    } finally {
      done = true;
      browser.tabs.onActivated.removeListener(activated);
      port?.disconnect();
    }
  }
  return {
    /** null when the reader or a change of page called it off; throws when it is not possible. */
    result: run(),
    cancel,
    whole() {
      wantsAll = true;
      port?.postMessage("whole");
    },
  };
}
