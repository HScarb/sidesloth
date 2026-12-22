import { expect, test } from "vitest";
import { changesBetween, merge, render } from "./diff";
import type { ViewLine } from "./types";

const near = (...lines: string[]) => lines.map((text): ViewLine => [text, 0]);

test("reports what came, went and changed, and nothing else", () => {
  const before = near('[a1] button "Edit"', '[a2] textbox "Name"', "Total 3");
  const after = near(
    '[a1] button "Edit"',
    '[a2] textbox "Name" = "Wang"',
    "[a5] dialog",
    "Total 4",
  );
  expect(render(changesBetween(before, after))).toEqual([
    "- Total 3",
    '~ [a2] textbox "Name" = "Wang"',
    "+ [a5] dialog",
    "+ Total 4",
  ]);
});

test("a line that only moved on or off the screen is not news", () => {
  const before: ViewLine[] = [
    ["Leaves the screen", 0.5],
    ["Comes on screen", 1.8],
  ];
  const after: ViewLine[] = [
    ["Leaves the screen", 1.8],
    ["Comes on screen", 0.5],
  ];
  expect(changesBetween(before, after)).toEqual([]);
});

test("a repeated line counts as often as it is there", () => {
  expect(changesBetween(near("Item", "Item"), near("Item"))).toEqual(["- Item"]);
  expect(changesBetween(near("Item"), near("Item", "Item", "Item"))).toEqual(["+ Item", "+ Item"]);
});

test("several steps read as one change: what came and went again is left out", () => {
  const first = changesBetween(near('[a1] button "Open"'), near('[a1] button "Open"', "Loading"));
  const second = changesBetween(
    near('[a1] button "Open"', "Loading"),
    near('[a1] button "Open"', "Ready"),
  );
  expect(merge(first, second)).toEqual(["+ Ready"]);
});
