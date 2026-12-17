import { expect, test } from "vitest";
import { tokenize } from "./tokenize";

test("Latin words are lowercased; CJK runs become characters and bigrams", () => {
  expect(tokenize("Fetch API 白蚁蛀蚀, ok")).toEqual([
    "白",
    "白蚁",
    "蚁",
    "蚁蛀",
    "蛀",
    "蛀蚀",
    "蚀",
    "fetch",
    "api",
    "ok",
  ]);
  expect(tokenize("蚁")).toEqual(["蚁"]);
  expect(tokenize("")).toEqual([]);
});
