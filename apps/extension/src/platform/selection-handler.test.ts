import { afterEach, expect, test, vi } from "vitest";
import type { Browser } from "wxt/browser";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { listenForSelection } from "./selection-handler";

afterEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for("sidesloth.selection"));
  vi.useRealTimers();
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

test("a settled selection is sent once, cut just over the limit, until the panel disconnects", () => {
  vi.useFakeTimers();
  let connect: (port: Browser.runtime.Port) => void = () => undefined;
  vi.spyOn(fakeBrowser.runtime.onConnect, "addListener").mockImplementation((fn) => {
    connect = fn;
  });
  vi.spyOn(fakeBrowser.runtime.onConnect, "removeListener").mockImplementation(() => undefined);
  let text = "";
  vi.spyOn(document, "getSelection").mockImplementation(
    () => ({ toString: () => text }) as Selection,
  );
  const postMessage = vi.fn();
  let close: () => void = () => undefined;
  const port = {
    name: "sidesloth-selection",
    sender: { id: fakeBrowser.runtime.id },
    postMessage,
    onDisconnect: {
      addListener: (fn: () => void) => {
        close = fn;
      },
    },
  };
  const select = (next: string) => {
    text = next;
    document.dispatchEvent(new Event("selectionchange"));
  };
  listenForSelection();
  connect(port as unknown as Browser.runtime.Port);
  expect(postMessage).not.toHaveBeenCalled();
  select("wor");
  vi.advanceTimersByTime(100);
  select(" words\n");
  vi.advanceTimersByTime(199);
  expect(postMessage).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(postMessage).toHaveBeenCalledExactlyOnceWith("words");
  select("words");
  vi.advanceTimersByTime(200);
  expect(postMessage).toHaveBeenCalledOnce();
  select("x".repeat(7000));
  vi.advanceTimersByTime(200);
  expect(postMessage).toHaveBeenLastCalledWith("x".repeat(6001));
  select("");
  close();
  select("late");
  vi.advanceTimersByTime(200);
  expect(postMessage).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});
