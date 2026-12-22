import type { ChatPart } from "@sidesloth/core";
import { expect, test, vi } from "vitest";
import {
  activeStep,
  confirmedActions,
  duration,
  enqueue,
  playback,
  preview,
  statistics,
  title,
  workOf,
} from "./work";

vi.mock("../i18n", () => ({
  language: () => "zh-CN",
  msg: (key: string, value?: string) => [key, value].join(" ").trim(),
}));

const parts: ChatPart[] = [
  { type: "reasoning", text: "  " },
  { type: "reasoning", text: "idea", state: "streaming" },
  { type: "step-start" },
  { type: "tool-list_tabs", toolCallId: "list", state: "input-available", input: {} },
  { type: "text", text: "plan" },
  { type: "reasoning", text: "again" },
  { type: "text", text: "answer" },
  { type: "text", text: "\n" },
];

test("groups ignore empty and metadata parts, preserving thought ordinals", () => {
  const { rows, final, expanded } = workOf(parts, "done");
  expect(rows.map((row) => row.index)).toEqual([1, 4, 5, 6]);
  expect(final?.text).toBe("answer");
  expect(expanded).toBe(false);
  const first = rows[0];
  if (!first || !("steps" in first)) throw Error("missing group");
  expect(first.steps[0]?.thought).toBe(1);
  expect(activeStep(first.steps, true)?.index).toBe(3);
  expect(activeStep(first.steps, false)).toBeUndefined();
  expect(statistics(first.steps, true)).toBe("steps_running 1");
  expect(statistics(first.steps.slice(0, 1), false)).toBe("work_thought");
  expect(workOf(parts.slice(0, 4), "done").expanded).toBe(true);
});

test.each(["running", "waiting", "failed", "stopped", "interrupted"] as const)(
  "%s defaults open",
  (status) => {
    const work = workOf(parts, status);
    expect(work.expanded).toBe(true);
    expect(!!work.final).toBe(status !== "running" && status !== "waiting");
  },
);

test("running rounds down; finished rounds to nearest, at least one, at most two units", () => {
  expect(title("done")).toBe("work_processed");
  expect(title("stopped", 10)).toBe("step_stopped");
  expect(title("interrupted")).toBe("history_interrupted");
  expect(duration(0)).toBe("1 work_second");
  expect(duration(0, true)).toBe("0 work_second");
  expect(duration(59500)).toBe("1 work_minute");
  expect(duration(59500, true)).toBe("59 work_second");
  expect(duration(3600000, true)).toBe("1 work_hour 0 work_minute 0 work_second");
  expect(duration(3661000)).toBe("1 work_hour 1 work_minute");
});

test("preview skips blank lines; queue preserves next and newest unless late", () => {
  expect(preview("a\n b \n  \n")).toEqual({ key: 2, text: "b" });
  const queue = enqueue([{ key: 1 }, { key: 2 }], { key: 3 });
  expect(playback(queue, 250)).toEqual([{ key: 1 }, { key: 3 }]);
  expect(playback(queue, 251)).toEqual([{ key: 3 }]);
  expect(enqueue<{ key: number; text?: string }>(queue, { key: 1, text: "updated" })).toEqual([
    { key: 1, text: "updated" },
    { key: 3 },
  ]);
});

test("what was done with approval is told from the record, and nothing is claimed without one", () => {
  const record = (steps: { status: "done" | "denied"; confirmed?: true }[]): ChatPart => ({
    type: "data-act",
    data: {
      toolCallId: "t",
      total: 2,
      started: false,
      changes: [],
      steps: steps.map((step) => ({ do: "click", name: "Submit", ...step })),
    },
  });
  expect(confirmedActions([{ type: "text", text: "I saved it!" }])).toBeNull();
  expect(confirmedActions([record([{ status: "done" }, { status: "denied" }])])).toEqual([]);
  expect(confirmedActions([record([{ status: "done", confirmed: true }])])).toHaveLength(1);
});
