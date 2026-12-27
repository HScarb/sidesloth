import { expect, it } from "vitest";
import { changes, summarize } from "./report";
import type { Row } from "./timeline";

const list: Row = {
  method: "POST",
  path: "/api/list",
  phase: "operation",
  status: 200,
  at: 0,
  body: { page: 1, category: "mountains" },
  query: { sort: "asc", limit: 20 },
};
const rows: Row[] = [
  list,
  { ...list, method: "GET", body: { page: 7 } },
  { ...list, path: "/api/filters", body: { page: 8 } },
  { ...list, body: { page: 2, category: "mountains", offset: 20 }, query: { sort: "desc" } },
];

it("counts calls by method and projected path in first-seen order", () => {
  expect(summarize(rows)).toEqual([
    { method: "POST", path: "/api/list", count: 2, first: 0 },
    { method: "GET", path: "/api/list", count: 1, first: 1 },
    { method: "POST", path: "/api/filters", count: 1, first: 2 },
  ]);
  expect(summarize([])).toEqual([]);
});

it("keeps same-path requests separate by origin and compares across a return visit", () => {
  const origin = "https://other.test:8443";
  const visits = [
    list,
    { ...list, origin, body: { page: 8 } },
    { ...list, body: { page: 2 } },
    { ...list, origin, body: { page: 9 } },
  ];
  expect(summarize(visits)).toEqual([
    { method: "POST", path: list.path, count: 2, first: 0 },
    { method: "POST", path: list.path, origin, count: 2, first: 1 },
  ]);
  expect(changes(visits, 1)).toEqual([]);
  expect(changes(visits, 2)).toEqual([{ source: "body", key: "page", before: 1, after: 2 }]);
  expect(changes(visits, 3)).toEqual([{ source: "body", key: "page", before: 8, after: 9 }]);
});

it("compares only known values in the same source of the immediately preceding call", () => {
  expect(changes(rows, 3)).toEqual([
    { source: "body", key: "page", before: 1, after: 2 },
    { source: "query", key: "sort", before: "asc", after: "desc" },
  ]);
  const missing = { ...list, body: undefined, query: { page: 3 } };
  expect(changes([list, missing, ...rows.slice(3)], 2)).toEqual([]);
  for (const index of [-1, 0, 1, 2, rows.length]) expect(changes(rows, index)).toEqual([]);
});

it("never infers a parameter change between indistinguishable masked paths", () => {
  const masked = rows.map((row) => ({ ...row, path: "/items/:redacted/details" }));
  expect(changes(masked, 3)).toEqual([]);
});
