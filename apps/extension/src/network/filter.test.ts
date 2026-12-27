import { describe, expect, it } from "vitest";
import { jsonBytes, maxBodyBytes, maxBytes, maxHeaders, maxRows } from "../recording/timeline";
import { filterHAR } from "./filter";
import { snapshotSchema } from "./snapshot";

const entry = (path: string, postData?: unknown) => ({
  request: { method: postData ? "POST" : "GET", url: `https://cdn.test:8080${path}`, postData },
  response: { status: 200 },
});
const masked = "[redacted]";

describe("DevTools Network projection", () => {
  it("keeps HTTP(S) resources across origins, frames and pages, with stable ties and unknown times", async () => {
    const early = "2026-12-27T00:00:00.000Z";
    const entries = [
      { ...entry("/late"), startedDateTime: "2026-12-27T00:00:01.250Z", time: 3.5, pageref: "new" },
      { ...entry("/unknown"), response: { status: 0 }, time: -1 },
      { ...entry("/old"), startedDateTime: early, pageref: "old", _resourceType: "image" },
      {
        request: { method: "GET", url: "http://frame.test/file.js" },
        startedDateTime: early,
        frameId: 1,
      },
      { ...entry("/old"), startedDateTime: early, _resourceType: "document" },
      { ...entry("/error"), response: { status: 0, _error: "net::ERR_FAILED" } },
    ];
    const snapshot = await filterHAR({ entries });
    expect(snapshot.rows.map((r) => [r.path, r.at, r.status, r.metrics?.durationMs])).toEqual([
      ["/old", 0, 200, undefined],
      ["/file.js", 0, "incomplete", undefined],
      ["/old", 0, 200, undefined],
      ["/late", 1250, 200, 3.5],
      ["/unknown", undefined, "incomplete", undefined],
      ["/error", undefined, "failed", undefined],
    ]);
    expect(snapshot.rows[1]?.origin).toBe("http://frame.test");
    expect(snapshot.rows[4]).not.toHaveProperty("at");
    expect(snapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it("projects only permitted fields; never touches response content, HAR shadow fields or private handles", async () => {
    const snapshot = await filterHAR({
      entries: [
        {
          request: {
            url: "https://test.example/api/gallery?page=1&page=2&text=%E6%B5%B7+sky#CANARY",
            method: "GET",
            headers: [
              { name: "ACCEPT", value: "application/json; q=1, text/plain, arbitrary/CANARY" },
              ...["Cookie", "Authorization", "Proxy-Authorization", "X-Custom"].map((name) => ({
                name,
                value: "CANARY",
              })),
            ],
            get queryString() {
              throw new Error("duplicate HAR data");
            },
          },
          response: {
            status: 302,
            headers: [
              { name: "Set-Cookie", value: "CANARY" },
              { name: "Content-Type", value: "text/html; charset=CANARY" },
            ],
            get content() {
              throw new Error("response body");
            },
          },
          get getContent() {
            throw new Error("response handle");
          },
        },
      ],
    });
    expect(snapshot.rows).toEqual([
      {
        format: 2,
        origin: "https://test.example",
        path: "/api/gallery",
        method: "GET",
        status: 302,
        query: "?page=1&page=2&text=%E6%B5%B7+sky",
        requestHeaders: [["accept", "application/json, text/plain"]],
        responseHeaders: [["content-type", "text/html"]],
      },
    ]);
    expect(snapshot.omitted).toBe(true);
    expect(snapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it("masks sensitive names, encoded credentials, path segments and tokens before returning any row", async () => {
    const secret = "CANARY";
    const keys = [
      "tOkEn",
      "pass",
      "session_id",
      "x-hmac",
      "state",
      "client_id",
      "auth%255Bpin%255D",
      "sig%2Evalue",
      "s%25252569d",
      "refresh",
      "p%40ssword",
      "t%C3%B3ken",
      "Bearer%20CANARY",
      "Basic+CANARY",
      "%2561pi_Key",
      "x-amz-signature",
      "auth%5Bpwd%5D",
      "p.a-s_s+word",
      "csrf",
      "set-cookie",
      "%FF",
      "code",
      "access%255Ftoken",
      "%EF%BD%90assWord",
    ];
    const snapshot = await filterHAR({
      entries: [
        entry(`/reset/${secret}?${keys.map((key) => `${key}=${secret}`).join("&")}&page=2`),
        entry(
          `/v1/%2574oken/${secret}/gallery?x=Bearer%20${secret}&y=sk-${secret}&z=a%253D${secret}&u=Basic%2520${secret}`,
        ),
        entry(
          `/api/session%3D${secret}/eyJabc.${secret}.xyz?next=https%3A%2F%2Fhost%2F%3Fkey%3D${secret}`,
        ),
        entry(`/items/${secret}abcd1234567890abcdef?x=${secret}abcd1234567890abcdef`),
        entry(`/u/alice%40${secret}.test?%2525252574oken=${secret}`),
      ],
    });
    expect(snapshot.rows).toHaveLength(5);
    expect(JSON.stringify(snapshot)).not.toContain(secret);
    expect(snapshot.rows[0]?.path).toContain(masked);
    expect(snapshot.rows[0]?.query).toContain("page=2");
    expect(snapshot.omitted).toBe(true);
    expect(snapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it("retains structured JSON and ordered form pairs after local filtering, not arbitrary bodies", async () => {
    const mimeType = "application/x-www-form-urlencoded";
    const entries = [
      {
        mimeType: "application/problem+json; charset=utf-8",
        text: '{"page":2,"nested":[{"sEcReT":"CANARY","ok":true}],"password":{"v":"CANARY"},"q":"Bearer CANARY"}',
      },
      { mimeType, text: "page=1&%2574oken=CANARY&page=2" },
      {
        mimeType: "multipart/form-data; boundary=x",
        params: [
          { name: "page", value: "1" },
          { name: "pwd", value: "CANARY" },
        ],
      },
      {
        mimeType: "multipart/form-data",
        params: [{ name: "file", fileName: "CANARY", value: "CANARY" }],
      },
      { mimeType: "text/plain", text: "CANARY" },
      { mimeType: "application/json", text: "{CANARY" },
      { mimeType: "application/json", text: '"CANARY"' },
      { mimeType: "application/json", text: "[".repeat(8000) + "]".repeat(8000) },
      { mimeType: "application/json", text: "界".repeat(maxBodyBytes / 2) },
    ].map((post) => entry("/form", post));
    const snapshot = await filterHAR({ entries });
    const bodies = snapshot.rows.map((r) => r.body);
    expect(JSON.parse(String(bodies[0]))).toEqual({
      page: 2,
      nested: [{ sEcReT: masked, ok: true }],
      password: masked,
      q: masked,
    });
    expect(bodies[1]).toEqual([
      ["page", "1"],
      ["%74oken", masked],
      ["page", "2"],
    ]);
    expect(bodies[2]).toEqual([
      ["page", "1"],
      ["pwd", masked],
    ]);
    expect(bodies.slice(3)).toEqual(
      ["file", "unreadable", "unreadable", "unreadable", "limit", "limit"].map((unavailable) => ({
        unavailable,
      })),
    );
    expect(JSON.stringify(snapshot)).not.toContain("CANARY");
    expect(snapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it("does not treat raw text as a form; handles empty HAR params without losing typed payloads", async () => {
    const mimeType = "application/x-www-form-urlencoded";
    const snapshot = await filterHAR({
      entries: [
        entry("/form", { mimeType, text: "CANARY" }),
        entry("/form", { mimeType, params: [], text: "page=2&color=red" }),
        entry("/form", {
          mimeType,
          params: [{ name: "id", value: "CANARY", fileName: "file.dat" }],
          text: "id=CANARY",
        }),
        entry("/json", { mimeType: "application/json", params: [], text: '{"limit":10}' }),
        { request: { method: "X-QUERY2", url: "https://test.example/ok" } },
        { request: { method: "tO-kEn-CANARY", url: "https://test.example/no" } },
      ],
    });
    expect(snapshot.rows.map((r) => r.body)).toEqual([
      { unavailable: "unreadable" },
      [
        ["page", "2"],
        ["color", "red"],
      ],
      { unavailable: "file" },
      '{"limit":10}',
      undefined,
    ]);
    expect(snapshot.rows.at(-1)?.method).toBe("X-QUERY2");
    expect(JSON.stringify(snapshot)).not.toContain("CANARY");
  });

  it("distinguishes an empty log from an invalid one and bounds URL and header work before parsing", async () => {
    await expect(filterHAR({})).rejects.toThrow();
    expect(await filterHAR({ entries: [] })).toEqual({ rows: [], limited: false, omitted: false });
    const url = "https://test.example/".padEnd(8192, "a");
    const headers = new Array(maxHeaders + 1);
    Object.defineProperty(headers, 0, {
      get() {
        throw new Error("too many headers");
      },
    });
    const entries = [
      "data:,no",
      "file:///tmp/file",
      "wss://bad",
      "https://user:pw@test.example",
      "broken",
      `${url}a`,
      url,
    ].map((url) => ({ request: { url, method: "GET", headers } }));
    const snapshot = await filterHAR({ entries });
    expect(snapshot.rows).toHaveLength(1);
    expect(snapshot.rows[0]?.requestHeaders).toBeUndefined();
    expect(snapshot.omitted).toBe(true);
    expect(snapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it("doesn't mistake descriptive hostnames for tokens or expose a credential subdomain", async () => {
    const entries = ["api-a-public-resource-server", "sk-CANARY", "a1b2c3d4e5f6a7b8c9d0"].map(
      (host) => ({
        request: { method: "GET", url: `https://${host}.example/assets/design/index.js` },
      }),
    );
    const snapshot = await filterHAR({ entries });
    expect(snapshot.rows.map((r) => r.origin + r.path)).toEqual([
      "https://api-a-public-resource-server.example/assets/design/index.js",
    ]);
    expect(snapshot.omitted).toBe(true);
  });

  it("stops as soon as the latest 500 rows fit and yields even when all candidates are excluded", async () => {
    const entries = Array.from({ length: maxRows + 1 }, (_, i) => entry(`/r/${i}`));
    Object.defineProperty(entries, 0, {
      get() {
        throw new Error("older entry");
      },
    });
    const snapshot = await filterHAR({ entries });
    expect(snapshot.limited).toBe(true);
    expect(snapshot.rows).toHaveLength(maxRows);
    expect(snapshot.rows[0]?.path).toBe("/r/1");
    const abort = new AbortController();
    const pending = filterHAR({ entries: new Array(5000).fill(null) }, abort.signal);
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("charges compact UTF-8 incrementally, including commas and brackets, before moving to older rows", async () => {
    const make = (bytes: number, start: string) => ({
      ...entry("/large", {
        mimeType: "application/json",
        text: JSON.stringify({ text: "海".repeat(Math.floor(bytes / 3)) + "!".repeat(bytes % 3) }),
      }),
      startedDateTime: `2026-12-27T00:00:${start}.000Z`,
    });
    const newer = new Array(99).fill(make(0, "59"));
    const base = await filterHAR({ entries: [make(0, "00"), ...newer] });
    const space = maxBytes - jsonBytes(base.rows);
    const each = Math.floor(space / 100);
    const entries = [make(space - each * 99, "00"), ...new Array(99).fill(make(each, "59"))];
    const snapshot = await filterHAR({ entries: [entry("/older"), ...entries] });
    expect(snapshot.limited).toBe(true);
    expect(jsonBytes(snapshot.rows)).toBe(maxBytes);
    expect(snapshotSchema.safeParse(snapshot).success).toBe(true);
    const first = snapshot.rows[0];
    if (!first) throw new Error("Missing first row");
    expect(
      snapshotSchema.safeParse({
        ...snapshot,
        rows: [{ ...first, path: `${first.path}x` }, ...snapshot.rows.slice(1)],
      }).success,
    ).toBe(false);
    entries[0] = make(space - each * 99 + 1, "00");
    const smaller = await filterHAR({ entries });
    expect(smaller.limited).toBe(true);
    expect(smaller.rows).toHaveLength(99);
    expect(smaller.rows[0]?.at).toBe(0);
  });
});
