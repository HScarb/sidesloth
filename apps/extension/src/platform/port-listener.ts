import { browser } from "wxt/browser";

export const PAGE_TIMEOUT_MS = 15_000;

export type Port = ReturnType<typeof browser.tabs.connect>;

// Each injection expects one connection. Don't leave a listener behind if the
// panel goes away between executeScript and tabs.connect.
function createListener(name: string, accept: (port: Port) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    clearTimeout(timer);
    timer = undefined;
    browser.runtime.onConnect.removeListener(connect);
  }
  function connect(port: Port) {
    if (port.name !== name || port.sender?.id !== browser.runtime.id) return;
    stop();
    accept(port);
  }
  return () => {
    if (timer === undefined) browser.runtime.onConnect.addListener(connect);
    else clearTimeout(timer);
    timer = setTimeout(stop, PAGE_TIMEOUT_MS);
  };
}

/** One listener per isolated world and key: a repeated injection reuses the first one. */
export function listenForPort(key: string, name: string, accept: (port: Port) => void) {
  const symbol = Symbol.for(key);
  let listen = Reflect.get(globalThis, symbol) as (() => void) | undefined;
  if (!listen) {
    listen = createListener(name, accept);
    Reflect.set(globalThis, symbol, listen);
  }
  listen();
}
