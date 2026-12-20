import { clearHighlight, highlight } from "@sidesloth/perception/highlight";
import { afterEach, expect, test, vi } from "vitest";
import type { Browser } from "wxt/browser";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { listenForHighlight } from "./highlight-handler";

vi.mock("@sidesloth/perception/highlight", () => ({
  clearHighlight: vi.fn(),
  highlight: vi.fn(() => "shown"),
}));

function receiver() {
  const listeners = new Set<(port: Browser.runtime.Port) => void>();
  vi.spyOn(fakeBrowser.runtime.onConnect, "addListener").mockImplementation((fn) =>
    listeners.add(fn),
  );
  vi.spyOn(fakeBrowser.runtime.onConnect, "removeListener").mockImplementation((fn) =>
    listeners.delete(fn),
  );
  function connect(id = fakeBrowser.runtime.id, name = "sidesloth-highlight") {
    let receive: (value: unknown) => void = () => {};
    let close: () => void = () => {};
    const postMessage = vi.fn();
    const port = {
      name,
      sender: { id },
      postMessage,
      onMessage: {
        addListener: (fn: typeof receive) => {
          receive = fn;
        },
      },
      onDisconnect: {
        addListener: (fn: typeof close) => {
          close = fn;
        },
      },
    };
    for (const listener of listeners) listener(port as unknown as Browser.runtime.Port);
    return { receive, close, postMessage };
  }
  return { connect, listeners };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for("sidesloth.highlight"));
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  fakeBrowser.reset();
});

const anchor = { start: "Opening lines", end: "Closing lines" };

test("only a named port from this extension can send a validated anchor", () => {
  const { connect, listeners } = receiver();
  listenForHighlight();
  listenForHighlight();
  expect(listeners.size).toBe(1);
  connect("another-extension").receive(anchor);
  connect(fakeBrowser.runtime.id, "chat").receive(anchor);
  const panel = connect();
  expect(listeners.size).toBe(0);
  panel.receive({ start: "missing end" });
  expect(panel.postMessage).toHaveBeenCalledWith("invalid");
  expect(highlight).not.toHaveBeenCalled();
  panel.receive(anchor);
  expect(highlight).toHaveBeenCalledExactlyOnceWith(document, anchor);
  expect(panel.postMessage).toHaveBeenLastCalledWith("shown");
  panel.close();
  expect(clearHighlight).toHaveBeenCalledExactlyOnceWith(document);
});

test("a late disconnect from a previous click does not clear the current highlight", () => {
  const { connect } = receiver();
  listenForHighlight();
  const first = connect();
  first.receive(anchor);
  listenForHighlight();
  const second = connect();
  second.receive(anchor);
  first.close();
  expect(clearHighlight).not.toHaveBeenCalled();
  second.close();
  expect(clearHighlight).toHaveBeenCalledOnce();
});

test("closing a panel before it connects cannot leave an orphaned listener", () => {
  vi.useFakeTimers();
  const { listeners } = receiver();
  listenForHighlight();
  vi.advanceTimersByTime(15_000);
  expect(listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
