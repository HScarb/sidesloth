import { expect, test } from "vitest";
import { evidence, evidenceBatches, evidenceLine } from "./share";
import type { Row } from "./timeline";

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
