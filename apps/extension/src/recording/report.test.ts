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

const raw = {
  format: 2,
  method: "POST",
  path: "/items/:redacted/%E5%B1%B1",
  phase: "operation",
  status: 200,
  at: 0,
} as const;

it("compares repeated URL and form values by name and occurrence on literal paths", () => {
  const calls: Extract<Row, { format: 2 }>[] = [
    {
      ...raw,
      query: "?tag=a+b&tag=&old=1",
      body: [
        ["city", "A"],
        ["city", "B"],
      ],
    },
    { ...raw, origin: "https://other.test", query: "?tag=unrelated" },
    {
      ...raw,
      query: "?tag=a%20b&new=2&tag=%E5%B1%B1",
      body: [
        ["city", "A"],
        ["city", ""],
        ["city", "C"],
      ],
    },
  ];
  expect(changes(calls, 2)).toEqual([
    { source: "body", key: "city[1]", before: "B", after: "" },
    { source: "query", key: "tag[1]", before: "", after: "山" },
  ]);
});

it("compares only shared nested JSON values without conflating literal keys or types", () => {
  const calls = [
    { ...raw, body: '{"filter":[{"page":1,"active":false}],"filter[0].page":0,"only":1}' },
    { ...raw, body: '{"filter":[{"page":"1","active":null}],"filter[0].page":0,"extra":2}' },
  ];
  expect(changes(calls, 1)).toEqual([
    { source: "body", key: "filter[0].page", before: 1, after: "1" },
    { source: "body", key: "filter[0].active", before: false, after: null },
  ]);
});

it("does not compare unavailable, unrelated or unreadable parameters, or skip over a gap", () => {
  const first = { ...raw, body: '{"page":1}', query: "?page=1" };
  for (const body of [
    undefined,
    "",
    "{not json",
    { unavailable: "file" as const },
    `${"[".repeat(12000)}1${"]".repeat(12000)}`,
  ]) {
    const gap: Row = body === undefined ? raw : { ...raw, body };
    expect(changes([first, gap, { ...raw, body: '{"page":2}', query: "?page=2" }], 2)).toEqual([]);
  }
});
