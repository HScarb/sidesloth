import * as z from "zod/mini";
import type { StopReason } from "./protocol";
import { detailed, type Field, maxRows, methods, parameters, type Row, routes } from "./timeline";

export type Recording = {
  id: string;
  origin: string;
  fields: Field[];
  reason: StopReason;
  rows: Row[];
  /** Completion time, not the time the page was opened. */
  createdAt: number;
  conversationId?: string;
};
export type RecordingRow = Omit<Recording, "rows"> & { count: number };

function origin(value: string) {
  if (value.length > 512 || !/^https?:\/\//.test(value)) return false;
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}

function path(value: string) {
  if (value.length > 176 || !value.startsWith("/")) return false;
  const parts = value.split("/");
  return parts.length <= 17 && parts.every((s) => !s || s === ":redacted" || routes.test(s));
}

// Build the archive validators only on first use, not on every panel startup.
function validators() {
  const id = z.string().check(z.regex(/^[\w-]{1,128}$/));
  const integer = z.int().check(z.nonnegative());
  const common = {
    id,
    origin: z.string().check(z.refine(origin)),
    createdAt: integer,
    fields: z
      .array(z.enum(detailed))
      .check(
        z.refine((fields) => !fields.includes("schema") && new Set(fields).size === fields.length),
      ),
    reason: z.enum(["stopped", "limit", "timeout", "changed", "revoked", "interrupted"]),
    conversationId: z.optional(id),
  };
  const params = z.record(z.string(), z.union([z.number(), z.string()])).check(
    z.refine((values) => {
      const safe = parameters((key) => values[key]);
      return !!safe && Object.keys(values).every((key) => safe[key] === values[key]);
    }),
  );
  const contentType = z.optional(z.enum(["application/json", "application/x-www-form-urlencoded"]));
  const row = z.strictObject({
    phase: z.literal("operation"),
    method: z.string().check(z.refine((method) => methods.has(method))),
    path: z.string().check(z.refine(path)),
    at: z.number(),
    status: z.union([
      z.int().check(z.minimum(100), z.maximum(599)),
      z.enum(["failed", "incomplete"]),
    ]),
    step: z.optional(integer),
    segment: z.optional(integer),
    query: z.optional(params),
    body: z.optional(params),
    requestHeaders: z.optional(
      z.strictObject({ contentType, accept: z.optional(z.enum(["application/json", "*/*"])) }),
    ),
    responseHeaders: z.optional(
      z.strictObject({
        contentType,
        cacheControl: z.optional(
          z
            .string()
            .check(
              z.maxLength(300),
              z.regex(
                /^(no-cache|no-store|private|public)(, (no-cache|no-store|private|public))*$/,
              ),
            ),
        ),
      }),
    ),
    metrics: z.optional(
      z.strictObject({
        durationMs: z.number().check(z.nonnegative()),
        declaredBytes: z.optional(z.int().check(z.nonnegative(), z.maximum(999_999_999_999_999))),
      }),
    ),
  });
  return {
    recording: z
      .strictObject({ ...common, rows: z.array(row) })
      .check(
        z.refine(({ rows, fields }) =>
          detailed.every(
            (field) =>
              field === "schema" || fields.includes(field) || rows.every((r) => !(field in r)),
          ),
        ),
      ),
    header: z.strictObject({
      ...common,
      // An empty string keeps detached recordings in the compound list index.
      conversationId: z.union([id, z.literal("")]),
      count: z.int().check(z.nonnegative(), z.maximum(maxRows)),
      bytes: z.int().check(z.positive()),
    }),
    ids: z.array(id),
  };
}
let schemas: ReturnType<typeof validators> | undefined;
const archive = () => (schemas ??= validators());

export function parseRecording(value: unknown): Recording {
  // Check before Zod allocates a result per request. Only bounded ASCII fields survive.
  if (
    value &&
    typeof value === "object" &&
    "rows" in value &&
    Array.isArray(value.rows) &&
    value.rows.length <= maxRows
  ) {
    const result = archive().recording.safeParse(value);
    if (result.success) return result.data;
  }
  throw new Error("Invalid recording");
}

export function parseRecordingRow(value: unknown): RecordingRow {
  const result = archive().header.safeParse(value);
  if (!result.success) throw new Error("Invalid recording header");
  const { bytes, conversationId, ...row } = result.data;
  return conversationId ? { ...row, conversationId } : row;
}

export function parseRecordingIds(value: unknown) {
  return archive().ids.parse(value);
}
