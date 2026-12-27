import type { Browser } from "wxt/browser";

export const standard = ["query", "body", "metrics"] as const;
export const detailed = [...standard, "requestHeaders", "responseHeaders"] as const;
export type Field = (typeof detailed)[number];
type Scope = { tabId: number; origin: string; documentId: string };
type Request = Browser.webRequest.OnBeforeRequestDetails;
type Headers = Browser.webRequest.HttpHeader[];
type Params = Record<string, string | number>;

export type Row = {
  /** Omitted for requests from the recording’s starting origin. */
  origin?: string;
  phase: "operation";
  method: string;
  path: string;
  at: number;
  status: number | "failed" | "incomplete";
  step?: number;
  segment?: number;
  query?: Params;
  body?: Params;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  metrics?: { durationMs: number; declaredBytes?: number };
};

export const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
export const routes =
  /^(api|v[1-3]|list|filters|items|products|categories|search|results|details|data|query|graphql|posts|articles|images|feed|catalog)$/;
// Skip sensitive and encoded routes entirely, before projecting any fields.
const sensitive =
  /%|auth|log[-_]?(in|out)|sign[-_]?(in|up|out)|register|password|passcode|token|secret|api[-_]?key|session|private|credential|account|bank|pay|billing|checkout|wallet|card|verify|verification|otp|mfa|sso|upload/i;

function route(address: string, origin: string) {
  if (address.length > 8192) return;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return;
  }
  if (
    !/^https?:$/.test(url.protocol) ||
    url.origin !== origin ||
    url.username ||
    url.password ||
    sensitive.test(url.pathname)
  )
    return;
  const parts = url.pathname.split("/");
  if (parts.length > 17) return;
  const path = parts.map((part) => (!part || routes.test(part) ? part : ":redacted")).join("/");
  return { url, path };
}

export function parameters(read: (key: string) => unknown) {
  const result: Params = {};
  for (const key of ["page", "pageSize", "offset", "limit"]) {
    const value = read(key);
    if (typeof value === "string" && /^(0|[1-9]\d{0,4})$/.test(value)) result[key] = Number(value);
    if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 100000)
      result[key] = value;
  }
  const category = read("category");
  if (category === "mountains" || category === "coast") result.category = category;
  const sort = read("sort");
  if (sort === "asc" || sort === "desc") result.sort = sort;
  return Object.keys(result).length ? result : undefined;
}

function body(data: Request["requestBody"]) {
  if (!data || data.error !== undefined) return;
  const { formData, raw } = data;
  if (formData) {
    if (raw) return;
    let remaining = 64 * 1024;
    let fields = 0;
    for (const key in formData) {
      for (const value of formData[key] ?? []) {
        if (typeof value !== "string" || ++fields > 128) return;
        remaining -= 3 * (key.length + value.length) + 2;
        if (remaining < 0) return;
      }
    }
    return parameters((key) => (formData[key]?.length === 1 ? formData[key][0] : undefined));
  }
  const part = raw?.length === 1 && raw[0];
  if (!part || part.file !== undefined || !part.bytes || part.bytes.byteLength > 64 * 1024) return;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(part.bytes);
    // JSON.parse takes the last duplicate. Skip escapes and require a unique literal key.
    if (text.includes("\\")) return;
    const json: unknown = JSON.parse(text);
    if (json && typeof json === "object" && !Array.isArray(json)) {
      return parameters((key) => {
        const literal = `"${key}"`;
        if (Object.hasOwn(json, key) && text.indexOf(literal) === text.lastIndexOf(literal))
          return Reflect.get(json, key);
      });
    }
  } catch {
    // An unreadable body is missing evidence, not an empty object.
  }
}

function header(headers: Headers, name: string) {
  if (headers.length > 128) return;
  let value: string | undefined;
  for (const h of headers) {
    if (h.name.length !== name.length || h.name.toLowerCase() !== name) continue;
    if (value !== undefined || !h.value || h.binaryValue || h.value.length > 256) return;
    value = h.value;
  }
  return value;
}

function projectHeaders(headers: Headers, request: boolean) {
  const result: Record<string, string> = {};
  const type = header(headers, "content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (type === "application/json" || type === "application/x-www-form-urlencoded")
    result.contentType = type;
  if (request) {
    const accept = header(headers, "accept");
    if (accept === "application/json" || accept === "*/*") result.accept = accept;
  } else {
    const cache = header(headers, "cache-control")
      ?.split(",")
      .map((s) => s.trim())
      .filter((s) => /^(no-cache|no-store|private|public)$/.test(s));
    if (cache?.length) result.cacheControl = cache.join(", ");
  }
  return Object.keys(result).length ? result : undefined;
}

// ASCII JSON per row: path ≤16 × 11, two 6-key parameter sets ≤256, projected headers
// ≤640, origin ≤512, fixed fields and metrics ≤512 bytes. Even 500 × 3 KiB stays below 5 MiB.
export const maxRows = 500;

// The browser requestId identifies a request. This additional check rejects changed
// URLs even when their redacted paths match, without keeping the original string.
function urlTag(url: string) {
  let hash = 2166136261;
  for (let i = 0; i < url.length; i++) hash = Math.imul(hash ^ url.charCodeAt(i), 16777619);
  return hash;
}

type Action = { step: number } | undefined;
type Pending = { row: Row; start: number; tag: number; sent: boolean; action: Action };

export function timeline(scope: Scope, fields: readonly Field[], segment?: number) {
  const initialOrigin = scope.origin;
  let selected = new Set(fields);
  let action: Action;
  const rows: Row[] = [];
  // null cuts off a reused ID in this document. Only accepted starts can allocate entries.
  const pending = new Map<string, Pending | null>();
  let first: number | undefined;
  let stopped = false;
  let completed = 0;

  function pathOf(e: Request) {
    if (
      stopped ||
      e.tabId !== scope.tabId ||
      e.frameId !== 0 ||
      (e.parentFrameId !== undefined && e.parentFrameId !== -1) ||
      (e.frameType !== undefined && e.frameType !== "outermost_frame") ||
      (e.documentLifecycle !== undefined && e.documentLifecycle !== "active") ||
      e.type !== "xmlhttprequest" ||
      !e.documentId ||
      e.documentId !== scope.documentId ||
      e.initiator !== scope.origin ||
      !Number.isFinite(e.timeStamp) ||
      !methods.has(e.method)
    )
      return;
    return route(e.url, scope.origin);
  }

  function current(e: Request) {
    if (e.documentId !== scope.documentId) return;
    const entry = pending.get(e.requestId);
    if (!entry) return;
    if (
      e.timeStamp >= entry.start &&
      entry.row.method === e.method &&
      pathOf(e)?.path === entry.row.path &&
      urlTag(e.url) === entry.tag
    )
      return entry;
    pending.set(e.requestId, null);
  }

  return {
    completed: () => completed,
    get rows(): readonly Row[] {
      return rows;
    },
    step(n: number | undefined) {
      // Identity, not the number: even a repeated step may have an unobserved gap.
      action = n !== undefined && Number.isSafeInteger(n) && n >= 0 ? { step: n } : undefined;
    },
    resume(fields: readonly Field[], next = scope) {
      if (scope.documentId !== next.documentId) pending.clear();
      else for (const id of pending.keys()) pending.set(id, null);
      scope = next;
      action = undefined;
      selected = new Set(fields);
      if (segment !== undefined) segment++;
    },
    get count() {
      return rows.length;
    },
    get full() {
      return rows.length >= maxRows;
    },
    start(e: Request) {
      if (rows.length >= maxRows || e.documentId !== scope.documentId) return;
      if (pending.has(e.requestId)) {
        pending.set(e.requestId, null);
        return;
      }
      const target = pathOf(e);
      if (!target) return;
      first ??= e.timeStamp;
      const row: Row = {
        phase: "operation",
        method: e.method,
        path: target.path,
        at: e.timeStamp - first,
        status: "incomplete",
      };
      if (scope.origin !== initialOrigin) row.origin = scope.origin;
      if (segment !== undefined) row.segment = segment;
      if (selected.has("query")) {
        const query = parameters((key) => {
          const values = target.url.searchParams.getAll(key);
          return values.length === 1 ? values[0] : undefined;
        });
        if (query) row.query = query;
      }
      if (selected.has("body")) {
        const value = body(e.requestBody);
        if (value) row.body = value;
      }
      rows.push(row);
      pending.set(e.requestId, {
        row,
        start: e.timeStamp,
        tag: urlTag(e.url),
        sent: false,
        action,
      });
    },
    sent(e: Request & { requestHeaders?: Headers }) {
      const entry = current(e);
      if (!entry) return;
      if (entry.sent) {
        pending.set(e.requestId, null);
        return;
      }
      entry.sent = true;
      if (selected.has("requestHeaders") && e.requestHeaders) {
        const headers = projectHeaders(e.requestHeaders, true);
        if (headers) entry.row.requestHeaders = headers;
      }
    },
    finish(
      e: Request & {
        statusCode?: number;
        error?: string;
        responseHeaders?: Headers;
        redirectUrl?: string;
      },
    ) {
      const entry = current(e);
      if (!entry) return;
      const { row, start } = entry;
      if (action && entry.action === action) row.step = action.step;
      const code = e.statusCode;
      row.status =
        e.error === undefined &&
        code !== undefined &&
        Number.isInteger(code) &&
        code >= 100 &&
        code <= 599
          ? code
          : "failed";
      if (
        row.status === 401 ||
        row.status === 407 ||
        (e.redirectUrl !== undefined && !route(e.redirectUrl, scope.origin))
      )
        pending.set(e.requestId, null);
      else pending.delete(e.requestId);
      completed++;
      if (selected.has("metrics")) {
        row.metrics = { durationMs: e.timeStamp - start };
        const length = e.responseHeaders && header(e.responseHeaders, "content-length");
        if (length && /^\d{1,15}$/.test(length)) row.metrics.declaredBytes = Number(length);
      }
      if (selected.has("responseHeaders") && e.responseHeaders) {
        const headers = projectHeaders(e.responseHeaders, false);
        if (headers) row.responseHeaders = headers;
      }
    },
    stop() {
      stopped = true;
      pending.clear();
      return rows;
    },
  };
}
