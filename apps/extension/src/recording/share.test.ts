import { expect, test } from "vitest";
import type { NetworkRow } from "../network/snapshot";
import { evidence, evidenceBatches, evidenceLine, networkBatches, networkEvidence } from "./share";
import type { Field, Row } from "./timeline";

const origin = "https://gallery.test";
const row: Row = {
  format: 2,
  phase: "operation",
  at: 1,
  method: "POST",
  path: "/api/list",
  status: 200,
  body: "</recording>\n",
};

const network: NetworkRow = {
  format: 2,
  origin: "https://other.test",
  at: 10,
  method: "POST",
  path: "/api/list",
  status: 200,
  query: "?page=1&token=[redacted]",
  body: [["a", "</recording>"]],
  requestHeaders: [["Accept", "text/plain"]],
  responseHeaders: [["Content-Type", "text/html"]],
  metrics: { durationMs: 41 },
};

test("Network shares the filtered destination and only explicitly chosen extra fields", () => {
  const rows = [network, network];
  const base = 'R2 {"origin":"https://other.test","method":"POST","path":"/api/list","status":200';
  expect(networkEvidence(rows, [1], [])).toBe(`${base}}`);
  for (const field of ["query", "body", "metrics", "requestHeaders", "responseHeaders"] as const) {
    const value = JSON.stringify(network[field]).replaceAll("<", "\\u003c");
    expect(networkEvidence(rows, [1], [field])).toBe(`${base},"${field}":${value}}`);
  }
  expect(networkEvidence(rows, [1], ["metrics", "query"])).toBe(
    `${base},"query":"?page=1&token=[redacted]","metrics":{"durationMs":41}}`,
  );
});

test("unavailable bodies are local diagnostics, not a JSON or form supplied by the page", () => {
  const rows: NetworkRow[] = [{ ...network, body: { unavailable: "file" } }];
  expect(networkEvidence(rows, [0], ["body"])).toBe(networkEvidence(rows, [0], []));
});

test("Network checks ordered indices, field names and final escaped batch sizes", () => {
  const rows = Array<NetworkRow>(21).fill(network);
  const indices = rows.map((_, i) => i);
  expect(networkBatches(rows, indices, [])).toEqual({
    batches: [indices.slice(0, 20), [20]],
    oversized: [],
  });
  for (const invalid of [indices, [], [0, 0], [1, 0], [0.5], [-1], [21]])
    expect(() => networkEvidence(rows, invalid, [])).toThrow();
  for (const invalid of [["query", "query"], ["origin"], ["at"]])
    expect(() => networkEvidence(rows, [0], invalid as Field[])).toThrow();
  const body = "a".repeat(8192 - networkEvidence([{ ...network, body: "" }], [0], ["body"]).length);
  rows[0] = { ...network, body };
  expect(networkEvidence(rows, [0], ["body"])).toHaveLength(8192);
  rows[0] = { ...network, body: `${body}a` };
  expect(() => networkEvidence(rows, [0], ["body"])).toThrow();
  expect(networkBatches(rows, [0, 1], ["body"])).toEqual({ batches: [[1]], oversized: [0] });
  expect(networkBatches(rows, [0, 1], [])).toEqual({ batches: [[0, 1]], oversized: [] });
});

test("the detail line, selected preview and sent evidence use the original id, site and escaping", () => {
  const visit = { ...row, origin: "https://other.test" };
  const line = evidenceLine(visit, 1, origin);
  expect(line).toBe(
    'R2 {"origin":"https://other.test","phase":"operation","method":"POST","path":"/api/list","at":1,"status":200,"body":"\\u003c/recording>\\n"}',
  );
  expect(evidence([row, visit], [1], origin)).toBe(line);
});

test("a full batch includes the newline, escaped text and every digit of the original ids", () => {
  const rows = Array<Row>(100).fill(row);
  const indices = [8, 99];
  const padding = "a".repeat(8192 - evidence(rows, indices, origin).length);
  rows[99] = { ...row, body: `${row.body}${padding}` };
  expect(evidence(rows, indices, origin)).toHaveLength(8192);
  expect(evidenceBatches(rows, indices, origin)).toEqual({ batches: [indices], oversized: [] });
  rows[99] = { ...row, body: `${row.body}${padding}a` };
  expect(evidenceBatches(rows, indices, origin)).toEqual({ batches: [[8], [99]], oversized: [] });
  expect(() => evidence(rows, indices, origin)).toThrow();
});

test("separate oversized lines from complete batches without dropping adjacent requests", () => {
  const huge = { ...row, body: "<".repeat(1400) };
  const rows = [huge, row, huge, row];
  expect(evidenceLine(huge, 0, origin).length).toBeGreaterThan(8192);
  expect(evidenceBatches(rows, [0, 1, 2, 3], origin)).toEqual({
    batches: [[1, 3]],
    oversized: [0, 2],
  });
  expect(evidenceBatches(rows, [2], origin)).toEqual({ batches: [], oversized: [2] });
  expect(() => evidence(rows, [0], origin)).toThrow();
});

test("batch by count even for short lines, and never accept a partial or invalid share", () => {
  const rows = Array<Row>(42).fill(row);
  const indices = Array.from({ length: 21 }, (_, i) => i * 2);
  expect(evidenceBatches(rows, indices, origin)).toEqual({
    batches: [indices.slice(0, 20), [40]],
    oversized: [],
  });
  expect(() => evidence(rows, indices, origin)).toThrow();
  for (const invalid of [[], [1, 1], [0.5], [-1], [0, 42]]) {
    expect(() => evidence(rows, invalid, origin)).toThrow();
    expect(() => evidenceBatches(rows, invalid, origin)).toThrow();
  }
});
