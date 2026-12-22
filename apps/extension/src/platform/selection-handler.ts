import { selectedText } from "@sidesloth/perception/selection";
import { EXCERPT_CHARS } from "./excerpt-limits";
import { listenForPort } from "./port-listener";

export const SELECTION_PORT = "sidesloth-selection";
const PAUSE_MS = 200;

/** While the panel is connected, sends it the selected text each time the selection settles. */
export function listenForSelection() {
  listenForPort("sidesloth.selection", SELECTION_PORT, (port) => {
    let sent = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const send = () => {
      // One character over the limit tells the panel that the text was cut.
      const text = selectedText(document).slice(0, EXCERPT_CHARS + 1);
      if (text === sent) return;
      sent = text;
      port.postMessage(text);
    };
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(send, PAUSE_MS);
    };
    document.addEventListener("selectionchange", changed);
    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", changed);
    });
    send();
  });
}
