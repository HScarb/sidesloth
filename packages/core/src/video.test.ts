import { expect, test } from "vitest";
import { clock, linkTimes, splitVideo } from "./video";

test("times read like the player's", () => {
  expect([0, 75.9, 3675].map(clock)).toEqual(["0:00", "1:15", "1:01:15"]);
});

test("numbers become times, and numbers that are no passage disappear", () => {
  expect(linkTimes("### 门底 [2](cite:2)\n- 更冷 [1](cite:1) [99]", [0, 135.4])).toBe(
    "### 门底 [2:15](time:135)\n- 更冷 [0:00](time:0)",
  );
});

test("the answer splits at the first heading with a time", () => {
  const chapters = "### 窗缝 [0:00](time:0)\n- 漏风 [0:45](time:45)\n### 门底 [2:15](time:135)";
  expect(splitVideo(`概述。\n\n- **要点**：说明\n\n${chapters}`)).toEqual({
    summary: "概述。\n\n- **要点**：说明",
    chapters,
  });
  // The model added its own titles for both parts.
  expect(splitVideo(`## 总结\n\n概述。\n\n## 章节\n\n${chapters}`)).toEqual({
    summary: "概述。",
    chapters,
  });
});

test("without the format everything stays in the summary, and a heading still being written waits", () => {
  expect(splitVideo("只有一段话 [0:45](time:45)。")).toEqual({
    summary: "只有一段话 [0:45](time:45)。",
    chapters: "",
  });
  expect(splitVideo("概述。\n\n### 窗")).toEqual({ summary: "概述。", chapters: "" });
});
