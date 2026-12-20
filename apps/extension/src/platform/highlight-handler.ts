import { clearHighlight, highlight } from "@sidesloth/perception/highlight";
import { anchorSchema } from "@sidesloth/perception/schema";
import { browser } from "wxt/browser";

export const HIGHLIGHT_PORT = "sidesloth-highlight";
export const PAGE_TIMEOUT_MS = 15_000;

type Port = ReturnType<typeof browser.tabs.connect>;

// Each injection expects one connection. Don't leave a listener behind if the
// panel goes away between executeScript and tabs.connect.
function createHandler() {
  let owner: Port | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    clearTimeout(timer);
    timer = undefined;
    browser.runtime.onConnect.removeListener(connect);
  }
  function connect(port: Port) {
    if (port.name !== HIGHLIGHT_PORT || port.sender?.id !== browser.runtime.id) return;
    stop();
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
  }
  return () => {
    if (timer === undefined) browser.runtime.onConnect.addListener(connect);
    else clearTimeout(timer);
    timer = setTimeout(stop, PAGE_TIMEOUT_MS);
  };
}

/** One handler per isolated world; an old port disconnect must not clear a newer highlight. */
export function listenForHighlight() {
  const key = Symbol.for("sidesloth.highlight");
  let listen = Reflect.get(globalThis, key) as (() => void) | undefined;
  if (!listen) {
    listen = createHandler();
    Reflect.set(globalThis, key, listen);
  }
  listen();
}
