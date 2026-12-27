import { expect, it } from "vitest";
import type { Browser } from "wxt/browser";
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

it("projects only selected fields in all 32 supported combinations", () => {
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
        phase: "operation",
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
    { frameType: "sub_frame" as const },
    { documentLifecycle: "prerender" as const },
    { parentFrameId: 2 },
    { url: `${scope.origin}/api/register` },
    { url: `${scope.origin}/api/api-key` },
    { documentId: undefined },
    { documentId: "old" },
    { initiator: "null" },
    { url: "http://127.0.0.1:3001/api/list" },
    { type: "image" as const },
    { url: `${scope.origin}/api/PRIVATE` },
    { method: "PRIVATE" },
    { url: `${scope.origin}/api/OAuth2/token` },
    { url: `${scope.origin}/v1/%6Cogin` },
    { url: `${scope.origin}/api/%2570ayments` },
    { url: `${scope.origin}/bank/account` },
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
      phase: "operation",
      method: "POST",
      path: "/api/list",
      query: { page: 1 },
      at: 0,
      status: "incomplete",
    },
  ]);
});

it("retains only known route segments outside the gallery, with bounded placeholders", () => {
  const run = timeline(scope, standard);
  for (const [i, path] of [
    "/v1/products/search",
    "/api/items/12345/details",
    "/unlisted/guest-name/list",
  ].entries()) {
    run.start({
      ...event,
      requestId: String(i),
      url: `${scope.origin}${path}?sort=desc&id=PRIVATE`,
    });
  }
  expect(run.stop().map(({ path, query }) => [path, query])).toEqual([
    ["/v1/products/search", { sort: "desc" }],
    ["/api/items/:redacted/details", { sort: "desc" }],
    ["/:redacted/:redacted/list", { sort: "desc" }],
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

it("omits duplicate JSON keys and skips mixed, binary, oversized or failed bodies", () => {
  const run = timeline(scope, standard);
  const bodies: Browser.webRequest.OnBeforeRequestDetails["requestBody"][] = [
    { raw: raw('{"page":1,"page":2,"sort":"asc"}') },
    { raw: raw('{"page":1,"p\\u0061ge":2}') },
    { raw: [{ ...raw('{"page":2}')[0], file: "PRIVATE" }] },
    { raw: raw('{"page":2}'), formData: { limit: ["4"] } },
    { formData: { page: ["3"], file: [new ArrayBuffer(4)] } },
    { formData: { page: ["3"], other: ["x".repeat(65536)] } },
    { raw: raw('{"page":2}'), error: "" },
  ];
  for (const [i, requestBody] of bodies.entries())
    run.start({ ...event, requestId: String(i), requestBody });
  const rows = run.stop();
  expect(rows).toHaveLength(bodies.length);
  expect(rows[0]?.body).toEqual({ sort: "asc" });
  expect(rows.slice(1).every((row) => !("body" in row))).toBe(true);
});

it("does not turn ambiguous headers into values or empty objects", () => {
  const run = timeline(scope, detailed);
  const duplicates = [
    { name: "Content-Type", value: "application/json" },
    { name: "content-type", value: "PRIVATE" },
    { name: "Content-Length", value: "123" },
    { name: "Content-Length", value: "456" },
  ];
  run.start(event);
  run.sent({ ...event, requestHeaders: duplicates });
  run.finish({ ...event, statusCode: 200, responseHeaders: duplicates });
  const [row] = run.stop();
  expect(row?.metrics).toStrictEqual({ durationMs: 0 });
  expect(row).not.toHaveProperty("requestHeaders");
  expect(row).not.toHaveProperty("responseHeaders");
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
  expect(rows[0]).toMatchObject({ body: params, query: params });
  expect(new TextEncoder().encode(JSON.stringify(rows)).length).toBeLessThan(5 * 1024 * 1024);
});

it("cuts off an ID after a cross-origin or sensitive redirect, even if it comes back", () => {
  for (const redirectUrl of ["https://other.test/api/list", `${scope.origin}/login`]) {
    const run = timeline(scope, detailed);
    run.start(event);
    run.finish({ ...event, statusCode: 302, redirectUrl });
    run.start({ ...event, url: redirectUrl });
    run.start({ ...event, url: `${scope.origin}/api/filters` });
    expect(run.stop().map((row) => [row.path, row.status])).toEqual([["/api/list", 302]]);
  }
});

it("never joins different requests that project to the same path or retries after a challenge", () => {
  const run = timeline(scope, detailed);
  const masked = { ...event, url: `${scope.origin}/items/123` };
  const mismatch = { ...masked, url: `${scope.origin}/items/456` };
  run.start(masked);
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
    [250, 2, undefined, 200, { page: 1 }],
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
