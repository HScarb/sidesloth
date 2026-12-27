import * as z from "zod/mini";
import {
  fitsForm,
  jsonBytes,
  maxBodyBytes,
  maxBytes,
  maxFormValues,
  maxHeaders,
  maxRows,
  type Row,
} from "../recording/timeline";

export type NetworkRow = Omit<
  Extract<Row, { format: 2 }>,
  "phase" | "at" | "origin" | "step" | "segment"
> & {
  origin: string;
  at?: number;
  phase?: never;
  step?: never;
  segment?: never;
};
export type Snapshot = { rows: NetworkRow[]; limited: boolean; omitted: boolean };

export const maxUrl = 8192;
export const maxHeaderLength = 1024;
const utf8 = new TextEncoder();
export const fitsText = (text: string) =>
  text.length <= maxBodyBytes && utf8.encode(text).length <= maxBodyBytes;

// Methods are case sensitive. Don't treat an arbitrary credential or a long token as a verb.
export function validMethod(method: unknown): method is string {
  return (
    typeof method === "string" &&
    /^[a-z][a-z0-9!#$&'*+.^_`|~-]{0,15}$/i.test(method) &&
    !/token|secret|pass|cookie|bearer|key|auth|session|^sk|^ghp|\d{10}/i.test(
      method.replace(/[^a-z0-9]/gi, ""),
    )
  );
}

export function validOrigin(value: string) {
  if (value.length > 512 || !/^https?:\/\//.test(value)) return false;
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}

// A media type alone can still carry an arbitrary secret in its subtype.
export const mediaType =
  /^(?:\*\/\*|application\/(?:json|problem\+json|ld\+json|xml|javascript|pdf|octet-stream|x-www-form-urlencoded)|text\/(?:plain|html|xml|css|javascript|event-stream|csv)|multipart\/form-data|image\/(?:\*|png|webp|avif|jpeg|gif|svg\+xml)|video\/mp4|audio\/mpeg)$/;

export const limit = { unavailable: "limit" } as const;
export const unreadable = { unavailable: "unreadable" } as const;

// Use the same depth and node budget at both ends of the port. Only the private parse tree is modified.
export function jsonBody(
  text: string,
  filter?: (key: string | undefined, value: unknown) => unknown,
) {
  if (!fitsText(text)) return limit;
  if (!/^\s*[[{]/.test(text)) return unreadable;
  let left = maxFormValues;
  function visit(input: unknown, depth: number, key?: string): unknown {
    if (depth > 16 || --left < 0) throw limit;
    const value = filter ? filter(key, input) : input;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) value[i] = visit(value[i], depth + 1);
    } else if (value && typeof value === "object") {
      const object = value as Record<string, unknown>;
      for (const name of Object.keys(object)) object[name] = visit(object[name], depth + 1, name);
    }
    return value;
  }
  try {
    const result = visit(JSON.parse(text), 0);
    if (!filter) return text;
    const encoded = JSON.stringify(result);
    return fitsText(encoded) ? encoded : limit;
  } catch (error) {
    return error === limit ? limit : unreadable;
  }
}

function validators() {
  const pairs = (limit: number) =>
    z.custom<[string, string][]>((value) => {
      if (!Array.isArray(value) || value.length > limit) return false;
      for (const pair of value) {
        if (
          !Array.isArray(pair) ||
          pair.length !== 2 ||
          typeof pair[0] !== "string" ||
          typeof pair[1] !== "string"
        )
          return false;
      }
      return fitsForm(value);
    });
  const headers = z.optional(
    pairs(maxHeaders).check(
      z.refine((list) =>
        list.every(
          ([name, value]) =>
            (name === "accept" || name === "content-type") &&
            value.length <= maxHeaderLength &&
            value.split(", ").every((part) => mediaType.test(part)),
        ),
      ),
    ),
  );
  const json = z.string().check(z.refine((text) => jsonBody(text) === text));
  const row = z.strictObject({
    format: z.literal(2),
    origin: z.string().check(z.refine(validOrigin)),
    method: z.string().check(z.refine(validMethod)),
    path: z.string().check(z.regex(/^\/[^?#\\\s]*$/)),
    query: z.optional(z.string().check(z.regex(/^(?:\?[^#\s]+)?$/))),
    at: z.optional(z.int().check(z.nonnegative())),
    status: z.union([
      z.int().check(z.minimum(100), z.maximum(599)),
      z.enum(["failed", "incomplete"]),
    ]),
    metrics: z.optional(z.strictObject({ durationMs: z.number().check(z.nonnegative()) })),
    body: z.optional(
      z.union([
        json,
        pairs(maxFormValues),
        z.strictObject({ unavailable: z.enum(["file", "limit", "unreadable"]) }),
      ]),
    ),
    requestHeaders: headers,
    responseHeaders: headers,
  });
  return z.strictObject({
    limited: z.boolean(),
    omitted: z.boolean(),
    // Reject before allocating an array of parsed rows or serializing an oversized message.
    rows: z.custom<NetworkRow[]>((input) => {
      if (!Array.isArray(input) || input.length > maxRows) return false;
      let bytes = 2;
      for (const item of input) {
        const parsed = row.safeParse(item);
        if (!parsed.success) return false;
        const { origin, path, query } = parsed.data;
        if (origin.length + path.length + (query?.length ?? 0) > maxUrl) return false;
        bytes += jsonBytes(parsed.data) + (bytes === 2 ? 0 : 1);
        if (bytes > maxBytes) return false;
      }
      return true;
    }),
  });
}

export const snapshotSchema = z.lazy(validators);
