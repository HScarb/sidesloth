import { clearHighlight, highlight } from "@sidesloth/perception/highlight";
import { anchorSchema } from "@sidesloth/perception/schema";
import { listenForPort, type Port } from "./port-listener";

export const HIGHLIGHT_PORT = "sidesloth-highlight";

/** An old port's disconnect must not clear a newer highlight. */
let owner: Port | undefined;

export function listenForHighlight() {
  listenForPort("sidesloth.highlight", HIGHLIGHT_PORT, (port) => {
    port.onDisconnect.addListener(() => {
      if (owner !== port) return;
      owner = undefined;
      clearHighlight(document);
    });
    port.onMessage.addListener((message: unknown) => {
      const anchor = anchorSchema.safeParse(message);
      const result = anchor.success ? highlight(document, anchor.data) : "invalid";
      if (result === "shown") owner = port;
      port.postMessage(result);
    });
  });
}
