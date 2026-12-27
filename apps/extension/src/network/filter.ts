import { yieldToPage } from "@sidesloth/perception/yield";
import * as z from "zod/mini";
import {
  fitsForm,
  jsonBytes,
  maxBodyBytes,
  maxBytes,
  maxFormValues,
  maxHeaders,
  maxRows,
} from "../recording/timeline";
import {
  fitsText,
  jsonBody,
  limit,
  maxHeaderLength,
  maxUrl,
  mediaType,
  type NetworkRow,
  type Snapshot,
  unreadable,
  validMethod,
  validOrigin,
} from "./snapshot";

type Fields = Record<string, unknown>;
type Pair = [string, string];
function fields(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Do not traverse, clone or stringify the browser's log. Inspect individual fields on demand.
const har = z.custom<{ entries: unknown[] }>((log) => fields(log) && Array.isArray(log.entries));
const mask = "[redacted]";
const sensitive =
  /token|pass|pwd|secret|credential|cookie|session|sid$|auth|bearer|^basic|csrf|xsrf|^sig|sig$|signature|hmac|key|jwt|nonce|^state$|refresh|clientid|otp|pin$|code$|reset|verify|ticket|assertion|saml|captcha|email|phone|cardnumber|cvv|密码|口令|密钥|令牌|签名|验证码/;
const token =
  /[a-z0-9_+-]{20,}|(?:^|\W)(?:sk|pk|ghp|gho|github_pat|xox[baprs]|api|key)[_-][\w-]{5,}|eyJ[\w-]*\.|\d{13,}/i;

// Decode only for inspection. Retain the original order, spelling and duplicates in the URL.
function inspect(text: string) {
  try {
    let decoded = text.normalize("NFKD");
    for (let i = 0; i < 3 && decoded.includes("%"); i++)
      decoded = decodeURIComponent(decoded).normalize("NFKD");
    if (
      /[%\p{Cc}\p{Cf}\uFFFD@:=;?&#\\/]/u.test(decoded) ||
      /(?:basic|bearer)[\s+]/i.test(decoded) ||
      token.test(decoded)
    )
      return;
    return decoded.toLowerCase().replace(/[^a-z0-9\p{Script=Han}]/gu, "");
  } catch {
    return;
  }
}

function privateValue(text: string) {
  const name = inspect(text);
  return name === undefined || sensitive.test(name);
}

function pair(key: string, value: string): Pair {
  const name = inspect(key);
  if (!name) return [mask, mask];
  return [key, sensitive.test(name) || privateValue(value) ? mask : value];
}

function route(address: unknown) {
  if (typeof address !== "string" || address.length > maxUrl || !/^https?:\/\//i.test(address))
    return;
  try {
    const url = new URL(address);
    if (url.username || url.password || url.href.length > maxUrl || !validOrigin(url.origin))
      return;
    if (
      url.hostname
        .split(".")
        .some((part) => /^(?:sk|pk|ghp|key|token|secret)[_-]|[a-z0-9]{20,}/i.test(part))
    )
      return;
    let hideNext = false;
    const path = url.pathname
      .split("/")
      .map((part) => {
        if (!part) return "";
        const hidden = privateValue(part);
        const result = hideNext || hidden ? mask : part;
        hideNext = hidden;
        return result;
      })
      .join("/");
    let query = "";
    if (url.search) {
      const parts = url.search.slice(1).split("&");
      if (parts.length <= maxFormValues) {
        query = `?${parts
          .map((part) => {
            if (!part) return "";
            const index = part.indexOf("=");
            if (index < 0) return privateValue(part) ? mask : part;
            const [key, value] = pair(part.slice(0, index), part.slice(index + 1));
            return `${key}=${value}`;
          })
          .join("&")}`;
      }
    }
    if (url.origin.length + path.length > maxUrl) return;
    if (url.origin.length + path.length + query.length > maxUrl) query = "";
    return {
      origin: url.origin,
      path,
      query,
      omitted: !!url.hash || path !== url.pathname || query !== url.search,
    };
  } catch {
    return;
  }
}

function jsonField(key: string | undefined, value: unknown) {
  if (key !== undefined) {
    const name = inspect(key);
    if (!name) throw unreadable;
    if (sensitive.test(name)) return mask;
  }
  if (typeof value === "string" && privateValue(value)) return mask;
  if (typeof value === "number" && (!Number.isFinite(value) || Math.abs(value) >= 1e12))
    return mask;
  return value;
}

function body(post: unknown): NonNullable<NetworkRow["body"]> {
  if (!fields(post) || typeof post.mimeType !== "string" || post.mimeType.length > maxHeaderLength)
    return unreadable;
  const type = post.mimeType.split(";", 1)[0]?.trim().toLowerCase();
  if (!type || (post.params !== undefined && !Array.isArray(post.params))) return unreadable;
  if (/^application\/(?:[\w.-]+\+)?json$/.test(type)) {
    if (typeof post.text !== "string" || post.params?.length) return unreadable;
    return jsonBody(post.text, jsonField);
  }
  if (type !== "application/x-www-form-urlencoded" && type !== "multipart/form-data")
    return unreadable;
  const pairs: Pair[] = [];
  if (post.params?.length) {
    if (post.params.length > maxFormValues) return limit;
    for (const item of post.params) {
      if (!fields(item)) return unreadable;
      if (item.fileName !== undefined || item.contentType !== undefined)
        return { unavailable: "file" };
      if (typeof item.name !== "string" || typeof item.value !== "string") return unreadable;
      pairs.push([item.name, item.value]);
    }
    if (!fitsForm(pairs)) return limit;
  } else {
    if (type === "multipart/form-data") return { unavailable: "file" };
    if (typeof post.text !== "string") return unreadable;
    if (!fitsText(post.text)) return limit;
    const parts = post.text.split("&", maxFormValues + 1);
    if (parts.length > maxFormValues) return limit;
    if (parts.some((part) => part && part.indexOf("=") <= 0)) return unreadable;
    for (const item of new URLSearchParams(post.text)) pairs.push(item);
  }
  const filtered = pairs.map(([key, value]) => pair(key, value));
  return fitsForm(filtered) ? filtered : limit;
}

function headers(raw: unknown, snapshot: Snapshot) {
  if (!Array.isArray(raw) || raw.length > maxHeaders) {
    snapshot.omitted = true;
    return;
  }
  let left = maxBodyBytes;
  const list: Pair[] = [];
  for (const item of raw) {
    if (!fields(item) || typeof item.name !== "string" || item.name.length > 12) {
      snapshot.omitted = true;
      continue;
    }
    const name = item.name.toLowerCase();
    if (
      (name !== "accept" && name !== "content-type") ||
      typeof item.value !== "string" ||
      item.value.length > maxHeaderLength
    ) {
      snapshot.omitted = true;
      continue;
    }
    left -= item.value.length + item.name.length;
    if (left < 0) {
      snapshot.omitted = true;
      return;
    }
    const value = item.value
      .split(",")
      .map((part) => part.split(";", 1)[0]?.trim().toLowerCase() ?? "")
      .filter((part) => mediaType.test(part))
      .join(", ");
    if (value !== item.value || !value) snapshot.omitted = true;
    if (value && value.length <= maxHeaderLength) list.push([name, value]);
  }
  if (fitsForm(list)) return list;
  snapshot.omitted = true;
}

function project(item: unknown, snapshot: Snapshot): NetworkRow | undefined {
  if (!fields(item) || !fields(item.request)) return;
  const request = item.request;
  if (!validMethod(request.method)) return;
  const target = route(request.url);
  if (!target) return;
  const { omitted, ...url } = target;
  snapshot.omitted ||= omitted;
  const response = fields(item.response) ? item.response : undefined;
  const status = response?.status;
  const error = response?._error ?? item._error;
  const row: NetworkRow = {
    format: 2,
    ...url,
    method: request.method,
    status:
      typeof error === "string" && error.length
        ? "failed"
        : typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
          ? status
          : "incomplete",
  };
  if (typeof item.time === "number" && Number.isFinite(item.time) && item.time >= 0)
    row.metrics = { durationMs: item.time };
  if (request.headers !== undefined) row.requestHeaders = headers(request.headers, snapshot);
  if (response?.headers !== undefined) row.responseHeaders = headers(response.headers, snapshot);
  if (request.postData !== undefined) {
    row.body = body(request.postData);
    if (
      typeof row.body === "string"
        ? row.body.includes(mask)
        : !Array.isArray(row.body) || row.body.some(([k, v]) => k === mask || v === mask)
    )
      snapshot.omitted = true;
  }
  return row;
}

function start(item: unknown) {
  const date = fields(item) && item.startedDateTime;
  if (
    typeof date !== "string" ||
    date.length > 40 ||
    !/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(date)
  )
    return;
  const time = Date.parse(date);
  return Number.isFinite(time) ? time : undefined;
}

export async function filterHAR(log: unknown, signal?: AbortSignal): Promise<Snapshot> {
  signal?.throwIfAborted();
  const parsed = har.safeParse(log);
  if (!parsed.success) throw new Error("Invalid Network log");
  const { entries } = parsed.data;
  const snapshot: Snapshot = { rows: [], limited: false, omitted: false };
  const { rows } = snapshot;
  let first = Infinity;
  let bytes = 2;
  let slice = performance.now();
  let batch = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (batch >= 64 || performance.now() - slice >= 4) {
      await yieldToPage();
      signal?.throwIfAborted();
      slice = performance.now();
      batch = 0;
    }
    batch++;
    const item = entries[i];
    const row = project(item, snapshot);
    if (!row) {
      snapshot.omitted = true;
      continue;
    }
    bytes += jsonBytes(row) + (rows.length ? 1 : 0);
    const time = start(item);
    const base = Math.min(first, time ?? Infinity);
    if (time !== undefined) row.at = time;
    rows.push(row);
    // Moving the first timestamp can change the width of earlier offsets. Only count their
    // digits close to the byte boundary, never serialize a retained row a second time.
    let size = bytes;
    if (size + rows.length * 22 >= maxBytes) {
      for (const r of rows) if (r.at !== undefined) size += 6 + String(r.at - base).length;
    }
    if (size > maxBytes) {
      rows.pop();
      snapshot.limited = true;
      break;
    }
    first = base;
    if (rows.length === maxRows || size === maxBytes) {
      snapshot.limited = i > 0;
      break;
    }
  }
  rows.reverse().sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  for (const row of rows) if (row.at !== undefined) row.at -= first;
  return snapshot;
}
