import type { Browser } from "wxt/browser";

export const standard = ["query", "body", "metrics"] as const;
export const detailed = [...standard, "requestHeaders", "responseHeaders"] as const;
export type Field = (typeof detailed)[number];
type Scope = { tabId: number; origin: string; documentId: string };
type Request = Browser.webRequest.OnBeforeRequestDetails;
type Headers = Browser.webRequest.HttpHeader[];
type Params = Record<string, string | number>;
type HeaderList = [string, string | number[]][];

type Facts = {
  /** Omitted for requests from the recording’s starting origin. */
  origin?: string;
  phase: "operation";
  method: string;
  path: string;
  at: number;
  status: number | "failed" | "incomplete";
  step?: number;
  segment?: number;
  metrics?: { durationMs: number; declaredBytes?: number };
};

type Captured = Facts & {
  format: 2;
  query?: string;
  body?: string | [string, string][] | { unavailable: "file" | "unreadable" | "limit" };
  requestHeaders?: HeaderList;
  responseHeaders?: HeaderList;
};

// Existing recordings have flat maps. Only the reader needs to accept them.
export type Row =
  | Captured
  | (Facts & {
      format?: undefined;
      query?: Params;
      body?: Params;
      requestHeaders?: Record<string, string>;
      responseHeaders?: Record<string, string>;
    });

export const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
export const maxRows = 500;
export const maxBytes = 5 * 1024 * 1024;
export const maxBodyBytes = 64 * 1024;
export const maxHeaders = 1024;
export const maxFormValues = 4096;
const encoder = new TextEncoder();
export const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;

export function fitsForm(pairs: [string, string | number][]) {
  let left = maxBodyBytes;
  for (const [key, value] of pairs) {
    const text = String(value);
    if (key.length + text.length > left) return false;
    left -= encoder.encode(key).length + encoder.encode(text).length;
    if (left < 0) return false;
  }
  return true;
}

function route(address: string, origin: string) {
  if (address.length > 8192) return;
  try {
    const url = new URL(address);
    if (
      /^https?:$/.test(url.protocol) &&
      url.origin === origin &&
      !url.username &&
      !url.password &&
      url.href.length <= 8192
    )
      return url;
  } catch {
    return;
  }
}

function body(data: NonNullable<Request["requestBody"]>): NonNullable<Captured["body"]> {
  const { formData, raw } = data;
  const unreadable = { unavailable: "unreadable" } as const;
  const limit = { unavailable: "limit" } as const;
  if (data.error !== undefined || (formData && raw)) return unreadable;
  if (formData) {
    const pairs: [string, string][] = [];
    for (const key of Object.keys(formData)) {
      for (const value of formData[key] ?? []) {
        if (typeof value !== "string") return unreadable;
        if (pairs.length >= maxFormValues) return limit;
        pairs.push([key, value]);
      }
    }
    return fitsForm(pairs) ? pairs : limit;
  }
  if (!raw) return unreadable;
  // Decode across part boundaries without reserializing JSON or opening files.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let left = maxBodyBytes;
  let text = "";
  try {
    for (const { file, bytes } of raw) {
      if (file !== undefined) return { unavailable: "file" };
      if (!bytes) return unreadable;
      left -= bytes.byteLength;
      if (left < 0) return limit;
      text += decoder.decode(bytes, { stream: true });
    }
    return text + decoder.decode();
  } catch {
    return unreadable;
  }
}

function headers(list: Headers): HeaderList | undefined {
  if (list.length > maxHeaders) return;
  const pairs: HeaderList = [];
  let left = maxBytes;
  for (const { name, value, binaryValue } of list) {
    const data = value ?? binaryValue ?? "";
    left -= name.length + data.length;
    if (left < 0) return;
    pairs.push([name, data]);
  }
  return pairs;
}

// Check the entire URL even when query capture is off, without retaining the query.
function urlTag(url: string) {
  let hash = 2166136261;
  for (let i = 0; i < url.length; i++) hash = Math.imul(hash ^ url.charCodeAt(i), 16777619);
  return hash;
}

type Action = { step: number } | undefined;
type Pending = {
  index: number;
  bytes: number;
  start: number;
  tag: number;
  sent: boolean;
  action: Action;
};

export function timeline(scope: Scope, fields: readonly Field[], segment?: number) {
  const initialOrigin = scope.origin;
  let selected = new Set(fields);
  let action: Action;
  const rows: Captured[] = [];
  // null cuts off a reused ID in this document. Only accepted starts can allocate entries.
  const pending = new Map<string, Pending | null>();
  let first: number | undefined;
  let stopped = false;
  let completed = 0;
  let left = maxBytes - 2; // Array brackets. Count only the changed row on each event.

  function save(entry: Pending, row: Captured) {
    const bytes = jsonBytes(row);
    const delta = bytes - entry.bytes + (entry.bytes === 0 && entry.index ? 1 : 0);
    if (delta > left) {
      left = 0;
      return false;
    }
    left -= delta;
    entry.bytes = bytes;
    rows[entry.index] = row;
    return true;
  }

  function pathOf(e: Request) {
    if (
      stopped ||
      !left ||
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
    const row = rows[entry.index];
    if (
      row &&
      e.timeStamp >= entry.start &&
      row.method === e.method &&
      pathOf(e)?.pathname === row.path &&
      urlTag(e.url) === entry.tag
    )
      return { entry, row: { ...row } };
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
      return rows.length >= maxRows || left === 0;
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
      const row: Captured = {
        format: 2,
        phase: "operation",
        method: e.method,
        path: target.pathname,
        at: e.timeStamp - first,
        status: "incomplete",
      };
      if (scope.origin !== initialOrigin) row.origin = scope.origin;
      if (segment !== undefined) row.segment = segment;
      if (selected.has("query")) row.query = target.search;
      if (selected.has("body") && e.requestBody) row.body = body(e.requestBody);
      const entry = {
        index: rows.length,
        bytes: 0,
        start: e.timeStamp,
        tag: urlTag(e.url),
        sent: false,
        action,
      };
      if (save(entry, row)) pending.set(e.requestId, entry);
    },
    sent(e: Request & { requestHeaders?: Headers }) {
      const match = current(e);
      if (!match) return;
      const { entry, row } = match;
      if (entry.sent) {
        pending.set(e.requestId, null);
        return;
      }
      entry.sent = true;
      if (selected.has("requestHeaders") && e.requestHeaders) {
        const values = headers(e.requestHeaders);
        if (!values) left = 0;
        else {
          row.requestHeaders = values;
          save(entry, row);
        }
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
      const match = current(e);
      if (!match) return;
      const { entry, row } = match;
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
      if (selected.has("metrics")) {
        row.metrics = { durationMs: e.timeStamp - entry.start };
        const lengths = e.responseHeaders?.filter((h) => h.name.toLowerCase() === "content-length");
        const length = lengths?.length === 1 && lengths[0]?.value;
        if (length && /^\d{1,15}$/.test(length)) row.metrics.declaredBytes = Number(length);
      }
      if (selected.has("responseHeaders") && e.responseHeaders) {
        const values = headers(e.responseHeaders);
        if (!values) {
          left = 0;
          return;
        }
        row.responseHeaders = values;
      }
      if (!save(entry, row)) return;
      if (
        row.status === 401 ||
        row.status === 407 ||
        (e.redirectUrl !== undefined && !route(e.redirectUrl, scope.origin))
      )
        pending.set(e.requestId, null);
      else pending.delete(e.requestId);
      completed++;
    },
    stop() {
      stopped = true;
      pending.clear();
      return rows;
    },
  };
}
