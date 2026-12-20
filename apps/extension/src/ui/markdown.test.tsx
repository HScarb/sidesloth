import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import Markdown from "./markdown";

/** Animation frames that run only when the test paints. */
function manualFrames() {
  const queue = new Map<number, FrameRequestCallback>();
  let next = 1;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    queue.set(next, callback);
    return next++;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => queue.delete(handle));
  return {
    paint() {
      const callbacks = [...queue.values()];
      queue.clear();
      for (const callback of callbacks) callback(performance.now());
    },
    pending: () => queue.size,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("streamed Markdown updates in place, and only registered citations are buttons", () => {
  manualFrames();
  const [text, setText] = createSignal("Hello");
  const cite = vi.fn();
  // Solid delegates clicks to the document, so the root must be attached.
  const el = document.body.appendChild(document.createElement("div"));
  const dispose = render(
    () => <Markdown text={text()} ctx={{ cite, known: (label) => label === 1 }} />,
    el,
  );
  flush();
  const first = el.querySelector("p");
  expect(first?.textContent).toBe("Hello");
  setText("Hello there");
  flush();
  expect(first?.textContent).toBe("Hello there");
  setText("Hello **world** [1](cite:1) [2](cite:2)");
  flush();
  expect(el.querySelector("p")).toBe(first);
  expect(el.querySelector("strong")?.textContent).toBe("world");
  expect(el.querySelector("[data-cite='2']")).toBeNull();
  expect(first?.textContent).toContain("2");
  el.querySelector<HTMLButtonElement>("[data-cite='1']")?.click();
  expect(cite).toHaveBeenCalledWith(1);
  dispose();
});

test("a long answer fills in over several frames, and closing cancels the frames left", () => {
  const frames = manualFrames();
  const text = Array.from({ length: 30 }, (_, i) => `Paragraph ${i}.`).join("\n\n");
  const el = document.createElement("div");
  const dispose = render(
    () => <Markdown text={text} ctx={{ cite: () => {}, known: () => false }} />,
    el,
  );
  flush();
  expect(el.querySelectorAll("p")).toHaveLength(12);
  frames.paint();
  flush();
  expect(el.querySelectorAll("p")).toHaveLength(24);
  expect(frames.pending()).toBe(1);
  dispose();
  expect(frames.pending()).toBe(0);
});
