import { expect, it } from "vitest";
import { detailed, standard, timeline } from "./timeline";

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
const requestBody = {
  raw: raw('{"page":2,"category":"mountains","nested":{"password":"PRIVATE"}}'),
};
const headers = [
  { name: "Authorization", value: "PRIVATE" },
  { name: "Cookie", value: "PRIVATE" },
  { name: "Set-Cookie", value: "PRIVATE" },
  { name: "content-type", value: "application/json; boundary=PRIVATE" },
  { name: "Accept", value: "application/json" },
  { name: "Cache-Control", value: "no-store, PRIVATE" },
  { name: "Content-Length", value: "45" },
];

it("projects only selected fields in all 64 combinations, keeping schema separate", () => {
  expect(standard).toEqual(["query", "body", "metrics"]);
  expect(detailed).toEqual([...standard, "requestHeaders", "responseHeaders", "schema"]);
  for (let mask = 0; mask < 64; mask++) {
    const selected = detailed.filter((_, i) => mask & (1 << i));
    const run = timeline(scope, selected);
    run.start({ ...event, requestBody });
    run.sent({ ...event, requestHeaders: headers });
    run.finish({ ...event, timeStamp: 1025, statusCode: 200, responseHeaders: headers });
    expect(run.enhance).toBe(!!(mask & 32));
    expect(run.stop()).toStrictEqual([
      {
        method: "POST",
        path: "/api/list",
        at: 0,
        status: 200,
        ...(mask & 1 && { query: { page: 1 } }),
        ...(mask & 2 && { body: { page: 2, category: "mountains" } }),
        ...(mask & 4 && { metrics: { durationMs: 25, declaredBytes: 45 } }),
        ...(mask & 8 && {
          requestHeaders: { accept: "application/json", contentType: "application/json" },
        }),
        ...(mask & 16 && {
          responseHeaders: { contentType: "application/json", cacheControl: "no-store" },
        }),
      },
    ]);
  }
});

it("drops other tabs, frames, documents, initiators and destinations before reading a body", () => {
  const run = timeline(scope, standard);
  for (const patch of [
    { tabId: 8 },
    { frameId: 1 },
    { documentId: undefined },
    { documentId: "old" },
    { initiator: "null" },
    { url: "http://127.0.0.1:3001/api/list" },
    { type: "image" as const },
    { url: `${scope.origin}/api/PRIVATE` },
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
    { method: "POST", path: "/api/list", query: { page: 1 }, at: 0, status: "incomplete" },
  ]);
});

it("keeps safe form fields but not ambiguous, malformed, large or unavailable values", () => {
  const run = timeline(scope, standard);
  const bodies = [
    { formData: { page: ["2"], offset: ["0", "3"], category: ["PRIVATE"] } },
    { raw: raw('{"page":1,"pageSize":50,"sort":"PRIVATE"}') },
    { raw: raw('{"page":2}'), error: "PRIVATE" },
    { raw: raw('{"page":2') },
    { raw: raw(`{"page":2,"text":"${"x".repeat(65536)}"}`) },
    { raw: [{ file: "PRIVATE" }] },
    { raw: raw('{"page":-3,"limit":99999999,"offset":{"key":"PRIVATE"}}') },
  ];
  for (const [i, requestBody] of bodies.entries()) {
    run.start({
      ...event,
      requestId: String(i),
      url: `${scope.origin}/api/list?page=2&page=3`,
      requestBody,
    });
  }
  const rows = run.stop();
  expect(rows.map((r) => r.body)).toEqual([
    { page: 2 },
    { page: 1, pageSize: 50 },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  expect(rows.every((r) => !("query" in r))).toBe(true);
  expect(JSON.stringify(rows)).not.toContain("PRIVATE");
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
