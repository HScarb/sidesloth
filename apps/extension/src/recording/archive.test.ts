import { expect, test } from "vitest";
import { parseRecording, type Recording } from "./archive";
import type { Row } from "./timeline";

const row: Row = {
  phase: "operation",
  method: "POST",
  path: "/api/v1/items/:redacted",
  at: 3.5,
  status: 200,
  query: { page: 0, pageSize: 99999, sort: "desc" },
  body: { offset: 0, limit: 10, category: "mountains" },
  requestHeaders: { contentType: "application/json", accept: "*/*" },
  responseHeaders: { cacheControl: "no-cache, private", contentType: "application/json" },
  metrics: { durationMs: 2.5, declaredBytes: 123 },
  step: 1,
  segment: 2,
};
const record: Recording = {
  id: "r",
  origin: "http://127.0.0.1:3000",
  fields: ["body", "query", "metrics", "requestHeaders", "responseHeaders"],
  rows: [row],
  reason: "limit",
  createdAt: 1,
};

test("only bounded, canonical, selected evidence can cross the archive boundary", () => {
  expect(parseRecording(record)).toEqual(record);
  expect(parseRecording({ ...record, reason: "sensitive" }).reason).toBe("sensitive");
  expect(parseRecording({ ...record, rows: Array(500).fill(row) }).rows).toHaveLength(500);
  for (const field of record.fields)
    expect(() =>
      parseRecording({ ...record, fields: record.fields.filter((f) => f !== field) }),
    ).toThrow();
  for (const invalid of [
    { origin: "https://example.test/path" },
    { origin: "https://name:password@example.test" },
    { origin: "chrome-extension://abc" },
    { origin: "not an origin" },
    { fields: [...record.fields, "schema"] },
    { fields: [...record.fields, "body"] },
    { rows: Array(501).fill(row) },
    { reason: "custom" },
    { id: "" },
    { createdAt: -1 },
    { raw: "secret" },
  ])
    expect(() => parseRecording({ ...record, ...invalid })).toThrow();
});

test("only non-starting canonical HTTP(S) origins belong on individual rows", () => {
  const other = { ...row, origin: "http://127.0.0.1:3001" };
  const mixed = { ...record, rows: [row, other, row] };
  expect(parseRecording(mixed)).toStrictEqual(mixed);
  for (const origin of [
    record.origin,
    "https://example.test/",
    "https://example.test:443",
    "https://example.test?key=secret",
    "https://user:password@example.test",
    "file:///tmp",
    `https://${"a".repeat(505)}`,
  ])
    expect(() => parseRecording({ ...record, rows: [{ ...row, origin }] })).toThrow();
});

const raw: Row = {
  ...row,
  format: 2,
  path: `${"/account".repeat(30)}/%2F`,
  query: "?token=%23&token=&flag",
  body: '{"x":"山川","x":"\\u1234"}',
  requestHeaders: [
    ["Authorization", "example"],
    ["Authorization", ""],
  ],
  responseHeaders: [
    ["X-Binary", [0, 255]],
    ["X-Binary", []],
  ],
};

test("raw rows keep ordered pairs, empty values and unavailable bodies only for selected fields", () => {
  const rows = [
    raw,
    {
      ...raw,
      query: "",
      body: [
        ["__proto__", ""],
        ["x", "1"],
        ["x", "2"],
      ],
    },
    ...["file", "unreadable", "limit"].map((unavailable) => ({ ...raw, body: { unavailable } })),
  ];
  const value = { ...record, rows };
  expect(parseRecording(value)).toStrictEqual(value);
  for (const field of record.fields)
    expect(() =>
      parseRecording({ ...value, fields: record.fields.filter((f) => f !== field) }),
    ).toThrow();
});

test("legacy dictionaries accept arbitrary scalar data, not nested values or prototype keys", () => {
  const legacy = {
    ...row,
    query: { key: "", page: "2" },
    body: { price: 0.5 },
    requestHeaders: { cookie: "example" },
  };
  expect(parseRecording({ ...record, rows: [legacy] }).rows).toStrictEqual([legacy]);
  for (const invalid of [
    { body: { nested: { token: "example" } } },
    { query: { ["__proto__"]: "x" } },
    { responseHeaders: { constructor: "x" } },
    { requestHeaders: { prototype: "x" } },
    { requestHeaders: { accept: 1 } },
    { responseHeaders: Object.fromEntries(Array.from({ length: 1025 }, (_, i) => [i, ""])) },
    { body: { key: "山".repeat(21846) } },
    { query: "?key=value" },
    { body: [["x", "1"]] },
  ])
    expect(() => parseRecording({ ...record, rows: [{ ...row, ...invalid }] })).toThrow();
});

test("corrupt rows, mixed formats and invalid URL components fail closed", () => {
  for (const invalid of [
    { format: 3 },
    { method: "CONNECT" },
    { path: "https://other.test/api" },
    { path: "/api?page=1" },
    { path: "/api#hash" },
    { status: 600 },
    { status: "net::ERR_SECRET" },
    { at: Number.POSITIVE_INFINITY },
    { segment: -1 },
    { step: 0.5 },
    { query: "page=1" },
    { query: "?x=#fragment" },
    { query: row.query },
    { body: row.body },
    { body: { unavailable: "other" } },
    { body: { unavailable: "file", name: "x" } },
    { body: [["key", 1]] },
    { requestHeaders: row.requestHeaders },
    { requestHeaders: [["x", [256]]] },
    { responseHeaders: [["x", [-1]]] },
    { responseHeaders: [["x", [1.5]]] },
    { responseHeaders: [["x", "", "extra"]] },
    { metrics: { durationMs: -1 } },
    { metrics: { durationMs: 1, declaredBytes: 1e15 } },
    { raw: "secret" },
  ])
    expect(() => parseRecording({ ...record, rows: [{ ...raw, ...invalid }] })).toThrow();
});

test("URL, body and pair bounds include the last permitted character, byte and pair", () => {
  const origin = "https://other.example.test:1234";
  const query = `?${"a".repeat(8192 - origin.length - raw.path.length - 1)}`;
  const body = `${"山".repeat(21845)}\n`;
  const headers = Array(1024).fill(["x", ""]);
  const form = Array(4096).fill(["山", "a".repeat(13)]);
  const full = { ...raw, origin, query, body, requestHeaders: headers, responseHeaders: headers };
  expect(parseRecording({ ...record, rows: [full, { ...raw, body: form }] }).rows).toHaveLength(2);
  for (const invalid of [
    { query: `${query}x` },
    { body: `${body}x` },
    { body: [["x", body]] },
    { body: [...Array(4096).fill(["", ""]), ["", ""]] },
    { requestHeaders: [...headers, ["x", ""]] },
    { responseHeaders: [...headers, ["x", ""]] },
  ])
    expect(() => parseRecording({ ...record, rows: [{ ...full, ...invalid }] })).toThrow();
});

test("the 5 MiB timeline limit counts compact JSON, not UTF-16 code units", () => {
  const rows = [raw, { ...raw, requestHeaders: [["x", ""]] }];
  const room = 5 * 1024 * 1024 - new TextEncoder().encode(JSON.stringify(rows)).length;
  const text = "山".repeat(Math.floor(room / 3)) + "x".repeat(room % 3);
  const parse = (value: string) =>
    parseRecording({ ...record, rows: [raw, { ...raw, requestHeaders: [["x", value]] }] });
  expect(parse(text).rows).toHaveLength(2);
  expect(() => parse(`${text}x`)).toThrow();
});
