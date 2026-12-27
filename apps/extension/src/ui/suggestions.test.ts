import { expect, test } from "vitest";
import { suggestions } from "./suggestions";

const empty = { pages: 0, current: false, excerpts: 0, files: [] };

test.each(["summary", "chapter"] as const)(
  "a video %s takes priority over other sources",
  (video) => {
    const mixed = { ...empty, pages: 2, excerpts: 1, files: [{ kind: "pdf" as const }] };
    expect(suggestions(mixed, video)).toEqual(["detail", "checklist", "timestamps"]);
    expect(suggestions(mixed)).toEqual(["explain", "translate", "points"]);
  },
);

test("a detached page never triggers fixed summary of the active tab", () => {
  expect(suggestions(empty)).toEqual([]);
  expect(suggestions({ ...empty, pages: 1 })).toEqual(["page", "checklist", "compare"]);
  expect(suggestions({ ...empty, pages: 2 })).toEqual(["table", "differences", "conclusions"]);
});
