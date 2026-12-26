import type { Browser } from "wxt/browser";

export const standard = ["query", "body", "metrics"] as const;
export const detailed = [...standard, "requestHeaders", "responseHeaders", "schema"] as const;
type Field = (typeof detailed)[number];
type Scope = { tabId: number; origin: string; documentId: string };
type Request = Browser.webRequest.OnBeforeRequestDetails;
type Headers = Browser.webRequest.HttpHeader[];
type Params = Record<string, string | number>;

type Row = {
  method: string;
  path: string;
  at: number;
  status: number | "failed" | "incomplete";
  query?: Params;
  body?: Params;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  metrics?: { durationMs: number; declaredBytes?: number };
};

// Phase 0 uses a closed vocabulary from the local gallery, not a guess at what
// arbitrary sites consider safe. Never copy an unknown key or path segment.
function parameters(read: (key: string) => unknown) {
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
  if (!data || data.error) return;
  const { formData, raw } = data;
  if (formData)
    return parameters((key) => (formData[key]?.length === 1 ? formData[key][0] : undefined));
  const bytes = raw?.length === 1 && raw[0]?.bytes;
  if (!bytes || bytes.byteLength > 64 * 1024) return;
  try {
    const json: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (json && typeof json === "object" && !Array.isArray(json)) {
      return parameters((key) => (Object.hasOwn(json, key) ? Reflect.get(json, key) : undefined));
    }
  } catch {
    // An unreadable body is missing evidence, not an empty object.
  }
}

function header(headers: Headers, name: string) {
  const value = headers.find((h) => h.name.toLowerCase() === name)?.value;
  return value && value.length <= 256 ? value : undefined;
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
  return result;
}

export function timeline(scope: Scope, fields: readonly Field[]) {
  const selected = new Set(fields);
  const rows: Row[] = [];
  const pending = new Map<string, { row: Row; start: number }>();
  let first: number | undefined;
  let stopped = false;

  function pathOf(e: Request) {
    if (
      stopped ||
      e.tabId !== scope.tabId ||
      e.frameId !== 0 ||
      e.type !== "xmlhttprequest" ||
      e.documentId !== scope.documentId ||
      e.initiator !== scope.origin ||
      e.url.length > 8192 ||
      (e.method !== "GET" && e.method !== "POST")
    )
      return;
    const url = new URL(e.url);
    if (url.origin === scope.origin && /^\/api\/(list|filters)$/.test(url.pathname)) return url;
  }

  function current(e: Request) {
    const entry = pending.get(e.requestId);
    if (entry && entry.row.method === e.method && pathOf(e)?.pathname === entry.row.path)
      return entry;
  }

  return {
    enhance: selected.has("schema"),
    completed: () => rows.filter((row) => row.status !== "incomplete").length,
    start(e: Request) {
      pending.delete(e.requestId);
      const url = pathOf(e);
      if (!url || rows.length >= 500) return;
      first ??= e.timeStamp;
      const row: Row = {
        method: e.method,
        path: url.pathname,
        at: e.timeStamp - first,
        status: "incomplete",
      };
      if (selected.has("query")) {
        const query = parameters((key) => {
          const values = url.searchParams.getAll(key);
          return values.length === 1 ? values[0] : undefined;
        });
        if (query) row.query = query;
      }
      if (selected.has("body")) {
        const value = body(e.requestBody);
        if (value) row.body = value;
      }
      rows.push(row);
      pending.set(e.requestId, { row, start: e.timeStamp });
    },
    sent(e: Request & { requestHeaders?: Headers }) {
      const entry = current(e);
      if (entry && selected.has("requestHeaders") && e.requestHeaders) {
        entry.row.requestHeaders = projectHeaders(e.requestHeaders, true);
      }
    },
    finish(e: Request & { statusCode?: number; error?: string; responseHeaders?: Headers }) {
      const entry = current(e);
      if (!entry) return;
      pending.delete(e.requestId);
      const { row, start } = entry;
      row.status = e.statusCode ?? "failed";
      if (selected.has("metrics")) {
        row.metrics = { durationMs: e.timeStamp - start };
        const length = e.responseHeaders && header(e.responseHeaders, "content-length");
        if (length && /^\d{1,15}$/.test(length)) row.metrics.declaredBytes = Number(length);
      }
      if (selected.has("responseHeaders") && e.responseHeaders) {
        row.responseHeaders = projectHeaders(e.responseHeaders, false);
      }
    },
    stop() {
      stopped = true;
      pending.clear();
      return rows;
    },
  };
}
