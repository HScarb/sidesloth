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

test("a corrupted timeline never exposes raw values, unknown routes or credentials", () => {
  for (const invalid of [
    { method: "CONNECT" },
    { path: "https://other.test/api" },
    { path: "/account/secret" },
    { path: "/api?page=1" },
    { path: "/api".repeat(17) },
    { status: 600 },
    { status: "net::ERR_SECRET" },
    { at: Number.POSITIVE_INFINITY },
    { segment: -1 },
    { step: 0.5 },
    { query: { page: "2" } },
    { query: { page: 100000 } },
    { query: { page: 1, key: "secret" } },
    { body: { category: "private" } },
    { body: { nested: { token: "secret" } } },
    { requestHeaders: { cookie: "secret" } },
    { requestHeaders: { contentType: "application/json;charset=user" } },
    { requestHeaders: { cacheControl: "public" } },
    { responseHeaders: { cacheControl: "private, secret" } },
    { responseHeaders: { accept: "*/*" } },
    { metrics: { durationMs: -1 } },
    { metrics: { durationMs: 1, declaredBytes: 1e15 } },
    { raw: "secret" },
  ])
    expect(() => parseRecording({ ...record, rows: [{ ...row, ...invalid }] })).toThrow();
});
