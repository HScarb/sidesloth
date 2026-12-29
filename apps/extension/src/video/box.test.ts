import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { createBox } from "./box";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("X offers copying but never auto-summary, page or chapter handoff", () => {
  vi.useFakeTimers();
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key) => key);
  const box = createBox("x", { act: vi.fn(), seek: vi.fn() });
  try {
    box.add("Intro\n### First [0:00](time:0)\n- point [0:05](time:5)");
    box.set({ at: "done", label: "model", revision: "rev" });
    vi.advanceTimersToNextFrame();
    const root = box.host.shadowRoot;
    expect(root?.textContent).toContain("video_copy");
    expect(root?.textContent).not.toContain("video_ask");
    expect(root?.querySelector('[role="menu"]')).toBeNull();
  } finally {
    box.dispose();
  }
});

test("only timed chapters of a completed version offer a question; scripted clicks do nothing", () => {
  vi.useFakeTimers();
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key) => key);
  const handlers = { act: vi.fn(), ask: vi.fn(), seek: vi.fn() };
  const box = createBox("youtube", handlers);
  const buttons = () =>
    [...(box.host.shadowRoot?.querySelectorAll("button") ?? [])].filter(
      (node) => node.textContent === "video_ask_chapter",
    );
  try {
    box.set({ at: "writing" });
    box.add(
      "Intro\n### First [0:00](time:0)\n- point [0:05](time:5)\n### Untimed\n### Next [0:20](time:20)",
    );
    vi.advanceTimersToNextFrame();
    expect(buttons()).toHaveLength(0);
    box.set({ at: "done", label: "stopped" });
    vi.advanceTimersToNextFrame();
    expect(buttons()).toHaveLength(0);
    box.set({ at: "done", label: "model", revision: "rev" });
    vi.advanceTimersToNextFrame();
    expect(buttons()).toHaveLength(2);
    for (const button of buttons()) button.click();
    box.host.shadowRoot?.querySelector<HTMLButtonElement>("[data-seek]")?.click();
    expect(handlers.ask).not.toHaveBeenCalled();
    expect(handlers.seek).not.toHaveBeenCalled();
    box.reset({ at: "busy", label: "reading" });
    vi.advanceTimersToNextFrame();
    expect(buttons()).toHaveLength(0);
  } finally {
    box.dispose();
  }
});
