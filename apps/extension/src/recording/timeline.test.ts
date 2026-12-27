import { expect, it } from "vitest";
import type { Browser } from "wxt/browser";
import { detailed, jsonBytes, maxBytes, standard, timeline } from "./timeline";

const scope = { tabId: 7, origin: "http://127.0.0.1:3000", documentId: "current" };
const event = {
  tabId: scope.tabId,
  documentId: scope.documentId,
  frameId: 0,
  parentFrameId: -1,
  type: "xmlhttprequest" as const,
  initiator: scope.origin,
  requestId: "browser-only-id",
  method: "POST",
  url: `${scope.origin}/api/list?page=1&search=PRIVATE#PRIVATE`,
  timeStamp: 1000,
};
const raw = (text: string) => [{ bytes: new TextEncoder().encode(text).buffer }];
const text = JSON.stringify({
  operationName: "Issues",
  variables: { page: 2, labels: ["a", "山川"] },
});
const requestBody = { raw: raw(text) };
const headers = [
  { name: "X-Trace", value: "test" },
  { name: "X-Trace", value: "" },
  { name: "content-type", value: "application/json; boundary=PRIVATE" },
  { name: "Accept", value: "application/json" },
  { name: "Cache-Control", value: "no-store, PRIVATE" },
  { name: "Content-Length", value: "45" },
];

it("retains only selected fields in all 32 supported combinations", () => {
  expect(standard).toEqual(["query", "body", "metrics"]);
  expect(detailed).toEqual([...standard, "requestHeaders", "responseHeaders"]);
  for (let mask = 0; mask < 32; mask++) {
    const selected = detailed.filter((_, i) => mask & (1 << i));
    const run = timeline(scope, selected);
    run.start({ ...event, requestBody });
    run.sent({ ...event, requestHeaders: headers });
    run.finish({ ...event, timeStamp: 1025, statusCode: 200, responseHeaders: headers });
    expect(run.stop()).toStrictEqual([
      {
        format: 2,
        phase: "operation",
        method: "POST",
        path: "/api/list",
        at: 0,
        status: 200,
        ...(mask & 1 && { query: "?page=1&search=PRIVATE" }),
        ...(mask & 2 && { body: text }),
        ...(mask & 4 && { metrics: { durationMs: 25, declaredBytes: 45 } }),
        ...(mask & 8 && { requestHeaders: headers.map((h) => [h.name, h.value]) }),
        ...(mask & 16 && { responseHeaders: headers.map((h) => [h.name, h.value]) }),
      },
    ]);
  }
});

it("drops other tabs, frames, documents, initiators and destinations before reading a body", () => {
  const run = timeline(scope, standard);
  for (const patch of [
    { tabId: 8 },
    { frameId: 1 },
    { frameType: "sub_frame" as const },
    { documentLifecycle: "prerender" as const },
    { parentFrameId: 2 },
    { documentId: undefined },
    { documentId: "old" },
    { initiator: "null" },
    { url: "http://127.0.0.1:3001/api/list" },
    { type: "image" as const },
    { method: "PRIVATE" },
    { url: `http://user:PRIVATE@127.0.0.1:3000/api/list` },
    { url: `blob:${scope.origin}/api/list` },
    { url: "not a URL" },
  ]) {
    run.start({
      ...event,
      ...patch,
      get requestBody(): never {
        throw new Error("out of scope");
      },
    });
  }
  run.start(event);
  expect(run.stop()).toStrictEqual([
    {
      format: 2,
      phase: "operation",
      method: "POST",
      path: "/api/list",
      query: "?page=1&search=PRIVATE",
      at: 0,
      status: "incomplete",
    },
  ]);
});

it("keeps encoded paths, repeated query keys, leading zeros and empty values", () => {
  const run = timeline(scope, standard);
  const path = "/owner/repo/authors/%E5%B1%B1/payload";
  const query = "?q=a+b&state=open&q=x%20y&x=&id=001&__proto__=ok";
  run.start({ ...event, url: scope.origin + path + query, requestBody });
  expect(run.stop()[0]).toMatchObject({ path, query, body: text });
});

it("keeps UTF-8 across raw parts and distinguishes forms, empty values and unavailable data", () => {
  const run = timeline(scope, standard);
  const source = String.raw`{"x":"山","x":[],"nested":{"q":"a\nb"}}`;
  const bytes = new TextEncoder().encode(source);
  const bodies: Browser.webRequest.OnBeforeRequestDetails["requestBody"][] = [
    { formData: { label: ["1", "2"], empty: [""] } },
    { raw: [{ bytes: bytes.slice(0, 7).buffer }, { bytes: bytes.slice(7).buffer }] },
    { raw: raw("") },
    { raw: raw("not JSON") },
    { raw: raw("x".repeat(65536)) },
    { raw: raw("山".repeat(22000)) },
    { formData: { q: ["x".repeat(65536)] } },
    { raw: [{ file: "local" }] },
    { raw: [{ bytes: new Uint8Array([255]).buffer }] },
    { raw: raw("unavailable"), error: "" },
    { raw: raw("mixed"), formData: {} },
  ];
  for (const [i, requestBody] of bodies.entries())
    run.start({ ...event, requestId: String(i), requestBody });
  const unavailable = { unavailable: "unreadable" };
  expect(run.stop().map((r) => r.body)).toEqual([
    [
      ["label", "1"],
      ["label", "2"],
      ["empty", ""],
    ],
    source,
    "",
    "not JSON",
    "x".repeat(65536),
    { unavailable: "limit" },
    { unavailable: "limit" },
    { unavailable: "file" },
    unavailable,
    unavailable,
    unavailable,
  ]);
});

it("preserves duplicate and binary headers without guessing a conflicting declared length", () => {
  const run = timeline(scope, detailed);
  run.start(event);
  run.finish({
    ...event,
    statusCode: 200,
    responseHeaders: [
      { name: "Content-Length", value: "45" },
      { name: "Content-Length", value: "46" },
      { name: "X-Bytes", binaryValue: [255] },
    ],
  });
  expect(run.stop()[0]).toMatchObject({
    responseHeaders: [
      ["Content-Length", "45"],
      ["Content-Length", "46"],
      ["X-Bytes", [255]],
    ],
    metrics: { durationMs: 0 },
  });
  expect(run.rows[0]?.metrics).not.toHaveProperty("declaredBytes");
});

it("counts actual JSON bytes across segments and freezes before an oversized next request", () => {
  const run = timeline(scope, standard);
  const body = { raw: raw('山"'.repeat(16000)) };
  for (let i = 0; i < 100; i++) {
    if (i === 30) run.resume(standard);
    run.start({ ...event, requestId: String(i), requestBody: body });
  }
  expect(run.full).toBe(true);
  const rows = run.stop();
  expect(rows.length).toBeGreaterThan(30);
  expect(jsonBytes(rows)).toBeLessThanOrEqual(maxBytes);
  expect(jsonBytes([...rows, rows[0]])).toBeGreaterThan(maxBytes);
});

it("isolates reused request IDs and late events across top documents", () => {
  const run = timeline(scope, detailed, 1);
  run.step(1);
  run.start(event);
  const origin = "https://other.test";
  run.resume(detailed, { ...scope, documentId: "next", origin });
  const next = {
    ...event,
    documentId: "next",
    initiator: origin,
    url: `${origin}/api/list`,
    timeStamp: 1020,
  };
  run.start(next);
  run.sent({ ...event, requestHeaders: headers });
  run.finish({ ...event, statusCode: 404, timeStamp: 1030 });
  run.start(event);
  run.finish({ ...next, statusCode: 200 });
  const rows = run.stop();
  expect(rows).toMatchObject([
    { segment: 1, at: 0, status: "incomplete" },
    { segment: 2, at: 20, status: 200, origin },
  ]);
  expect(rows.every((r) => !r.requestHeaders && !r.step)).toBe(true);
});

it("signals full on the 500th start, with room for every selected field under 5 MiB", () => {
  const run = timeline(scope, detailed);
  const origin = `https://${"a".repeat(500)}.org`;
  run.resume(detailed, { ...scope, origin, documentId: "next" });
  const params = {
    page: 99999,
    pageSize: 99999,
    offset: 99999,
    limit: 99999,
    category: "mountains",
    sort: "desc",
  };
  const url = `${origin}${"/12345".repeat(16)}?page=99999&pageSize=99999&offset=99999&limit=99999&category=mountains&sort=desc`;
  const responseHeaders = [
    { name: "Cache-Control", value: "public,".repeat(36) },
    { name: "Content-Length", value: "9".repeat(15) },
    { name: "Content-Type", value: "application/x-www-form-urlencoded" },
  ];
  for (let i = 0; i < 500; i++) {
    expect(run.count).toBe(i);
    expect(run.full).toBe(false);
    const e = { ...event, documentId: "next", initiator: origin, requestId: String(i), url };
    run.start({ ...e, requestBody: { raw: raw(JSON.stringify(params)) } });
    if (i < 499) {
      run.sent({ ...e, requestHeaders: headers });
      run.finish({ ...e, responseHeaders, statusCode: 200 });
    }
  }
  expect(run.full).toBe(true);
  run.start(event);
  expect(run.count).toBe(500);
  expect(run.completed()).toBe(499);
  const rows = run.stop();
  expect(rows[0]).toMatchObject({ body: JSON.stringify(params), query: new URL(url).search });
  expect(new TextEncoder().encode(JSON.stringify(rows)).length).toBeLessThan(5 * 1024 * 1024);
});

it("cuts off an ID after a cross-origin redirect, even if it comes back", () => {
  for (const redirectUrl of ["https://other.test/api/list", "https://other.test/login"]) {
    const run = timeline(scope, detailed);
    run.start(event);
    run.finish({ ...event, statusCode: 302, redirectUrl });
    run.start({ ...event, url: redirectUrl });
    run.start({ ...event, url: `${scope.origin}/api/filters` });
    expect(run.stop().map((row) => [row.path, row.status])).toEqual([["/api/list", 302]]);
  }
});

it("never joins different requests that use the same request ID or retries after a challenge", () => {
  const run = timeline(scope, detailed);
  const original = { ...event, url: `${scope.origin}/items/123` };
  const mismatch = { ...original, url: `${scope.origin}/items/456` };
  run.start(original);
  run.sent({ ...mismatch, requestHeaders: headers });
  run.finish({ ...mismatch, statusCode: 200 });
  const other = { ...event, requestId: "second" };
  run.start(other);
  run.finish({ ...other, url: `${scope.origin}/api/list?page=9`, statusCode: 200 });
  const retry = { ...event, requestId: "third" };
  run.start(retry);
  run.finish({ ...retry, statusCode: 401 });
  run.start(retry);
  run.finish({ ...retry, statusCode: 200 });
  const rows = run.stop();
  expect(rows.map((r) => r.status)).toEqual(["incomplete", "incomplete", 401]);
  expect(rows[0]).not.toHaveProperty("requestHeaders");
  expect(run.completed()).toBe(1);
});

it("links only requests completed within one action; resumed segments use the original clock", () => {
  const run = timeline(scope, [], 1);
  const sameStep = { ...event, requestId: "same" };
  const pending = { ...event, requestId: "pending" };
  const next = { ...event, requestId: "next", timeStamp: 1250 };
  run.step(1);
  run.start(event);
  run.start(sameStep);
  run.finish({ ...sameStep, statusCode: 200 });
  run.step(undefined);
  run.step(1);
  run.finish({ ...event, statusCode: 200 });
  run.start(pending);
  run.resume(["query"]);
  run.finish({ ...pending, statusCode: 200 });
  run.start(next);
  run.finish({ ...next, statusCode: 200 });
  expect(run.stop().map((r) => [r.at, r.segment, r.step, r.status, r.query])).toEqual([
    [0, 1, undefined, 200, undefined],
    [0, 1, 1, 200, undefined],
    [0, 1, undefined, "incomplete", undefined],
    [250, 2, undefined, 200, "?page=1&search=PRIVATE"],
  ]);
});

it("keeps concurrent calls and redirect hops separate; stop freezes unfinished calls", () => {
  const run = timeline(scope, standard);
  const other = { ...event, requestId: "second", timeStamp: 1002 };
  run.start(event);
  run.start(other);
  run.finish({ ...other, timeStamp: 1004, error: "PRIVATE" });
  run.finish({ ...event, timeStamp: 1005, statusCode: 302 });
  run.start({ ...event, timeStamp: 1006, url: `${scope.origin}/api/filters` });
  const rows = run.stop();
  run.finish({ ...event, timeStamp: 1007, statusCode: 200 });
  run.start(event);
  expect(rows.map((r) => [r.at, r.path, r.status, r.metrics])).toEqual([
    [0, "/api/list", 302, { durationMs: 5 }],
    [2, "/api/list", "failed", { durationMs: 2 }],
    [6, "/api/filters", "incomplete", undefined],
  ]);
  expect(run.stop()).toEqual(rows);
});
