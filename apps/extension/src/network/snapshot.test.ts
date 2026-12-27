import { expect, it } from "vitest";
import { maxBodyBytes, maxFormValues, maxHeaders, maxRows } from "../recording/timeline";
import { snapshotSchema } from "./snapshot";

const row = {
  format: 2,
  origin: "https://cdn.test",
  method: "PROPFIND",
  path: "/api",
  status: 200,
};
const snapshot = { rows: [row], limited: false, omitted: false };

it("accepts only bounded Network rows, not recording fields, raw HAR or response content", () => {
  expect(snapshotSchema.parse(snapshot)).toEqual(snapshot);
  expect(snapshotSchema.safeParse({ ...snapshot, entries: [] }).success).toBe(false);
  expect(snapshotSchema.safeParse({ ...snapshot, rows: new Array(maxRows + 1) }).success).toBe(
    false,
  );
  for (const extra of [
    { phase: "operation" },
    { step: 1 },
    { segment: 1 },
    { response: {} },
    { at: -1 },
    { status: 0 },
    { metrics: { durationMs: -1 } },
    { origin: "file:///" },
    { origin: "https://u:p@cdn.test" },
    { origin: "https://cdn.test/" },
    { method: "GET /" },
    { method: "A".repeat(80) },
    { path: "/api?x=1" },
    { path: `/${"a".repeat(8192)}` },
    { query: "?x=1#fragment" },
    { body: "plain text" },
    { body: "[".repeat(5000) + "]".repeat(5000) },
    { body: `[${"0,".repeat(maxFormValues)}0]` },
    { requestHeaders: [null] },
    { requestHeaders: {} },
    { body: JSON.stringify({ x: "海".repeat(maxBodyBytes / 2) }) },
    { body: new Array(maxFormValues + 1) },
    { body: { unavailable: "file", fileName: "test" } },
    { requestHeaders: new Array(maxHeaders + 1) },
    { requestHeaders: [["authorization", "x"]] },
    { responseHeaders: [["content-type", "application/json; extra=data"]] },
  ]) {
    expect(snapshotSchema.safeParse({ ...snapshot, rows: [{ ...row, ...extra }] }).success).toBe(
      false,
    );
  }
});
