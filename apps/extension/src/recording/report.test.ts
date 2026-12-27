import { expect, it } from "vitest";
import type { NetworkRow } from "../network/snapshot";
import { changes } from "./report";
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

it("keeps same-path requests separate by origin and compares across a return visit", () => {
  const origin = "https://other.test:8443";
  const visits = [
    list,
    { ...list, origin, body: { page: 8 } },
    { ...list, body: { page: 2 } },
    { ...list, origin, body: { page: 9 } },
  ];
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

it("excludes Network masks on either side without shifting repeated query or form positions", () => {
  const row: NetworkRow = {
    format: 2,
    origin: "https://gallery.test",
    method: "POST",
    path: "/gallery",
    status: 200,
    query: "?tag=%5Bredacted%5D&tag=a&page=1&[redacted]=3",
    body: '{"id":"[redacted]","sort":"asc","[redacted]":{"x":2}}',
  };
  const next = {
    ...row,
    query: "?tag=old&tag=b&page=[redacted]&[redacted]=4",
    body: '{"id":2,"sort":"desc","[redacted]":{"x":3}}',
  };
  expect(changes([row, next], 1)).toEqual([
    { source: "body", key: "sort", before: "asc", after: "desc" },
    { source: "query", key: "tag[1]", before: "a", after: "b" },
  ]);
  for (const path of ["/gallery/[redacted]", "/gallery/%5Bredacted%5D"]) {
    expect(
      changes(
        [
          { ...row, path },
          { ...next, path },
        ],
        1,
      ),
    ).toEqual([]);
  }
  const form: NetworkRow = {
    ...row,
    body: [
      ["name", "a"],
      ["name", "b"],
    ],
  };
  expect(
    changes(
      [
        form,
        {
          ...form,
          body: [
            ["name", "[redacted]"],
            ["name", "c"],
          ],
        },
      ],
      1,
    ),
  ).toEqual([{ source: "body", key: "name[1]", before: "b", after: "c" }]);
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
