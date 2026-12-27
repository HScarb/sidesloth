import * as z from "zod/mini";
import { recordingFields, type StopReason } from "./protocol";
import {
  detailed,
  type Field,
  fitsForm,
  jsonBytes,
  maxBodyBytes,
  maxBytes,
  maxFormValues,
  maxHeaders,
  maxRows,
  methods,
  type Row,
} from "./timeline";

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

// Build the archive validators only on first use, not on every panel startup.
function validators() {
  const id = z.string().check(z.regex(/^[\w-]{1,128}$/));
  const integer = z.int().check(z.nonnegative());
  const common = {
    id,
    origin: z.string().check(z.refine(origin)),
    createdAt: integer,
    fields: recordingFields,
    reason: z.enum([
      "stopped",
      "limit",
      "timeout",
      "sensitive",
      "changed",
      "revoked",
      "interrupted",
    ]),
    conversationId: z.optional(id),
  };
  const base = {
    origin: z.optional(common.origin),
    phase: z.literal("operation"),
    method: z.string().check(z.refine((method) => methods.has(method))),
    path: z.string().check(z.regex(/^\/[^?#]*$/)),
    at: z.number(),
    status: z.union([
      z.int().check(z.minimum(100), z.maximum(599)),
      z.enum(["failed", "incomplete"]),
    ]),
    step: z.optional(integer),
    segment: z.optional(integer),
    metrics: z.optional(
      z.strictObject({
        durationMs: z.number().check(z.nonnegative()),
        declaredBytes: z.optional(z.int().check(z.nonnegative(), z.maximum(999_999_999_999_999))),
      }),
    ),
  };
  const utf8 = new TextEncoder();
  // Check before z.record strips __proto__. Raw names are tuple values, never object keys.
  const dictionary = (limit: number) =>
    z.custom<Record<string, unknown>>(
      (value) =>
        value !== null &&
        typeof value === "object" &&
        !Object.hasOwn(value, "__proto__") &&
        !Object.hasOwn(value, "constructor") &&
        !Object.hasOwn(value, "prototype") &&
        Object.keys(value).length <= limit,
    );
  const params = z.pipe(
    dictionary(maxFormValues),
    z.record(z.string(), z.union([z.number(), z.string()])),
  );
  const legacyHeaders = z.optional(
    z.pipe(dictionary(maxHeaders), z.record(z.string(), z.string())),
  );
  const legacy = z.strictObject({
    ...base,
    format: z.optional(z.undefined()),
    query: z.optional(params),
    body: z.optional(params.check(z.refine((data) => fitsForm(Object.entries(data))))),
    requestHeaders: legacyHeaders,
    responseHeaders: legacyHeaders,
  });
  // Reject excessive lengths before Zod allocates a result per element.
  const bounded = (limit: number) =>
    z.custom<unknown[]>((a) => Array.isArray(a) && a.length <= limit);
  const text = z
    .string()
    .check(z.refine((s) => s.length <= maxBodyBytes && utf8.encode(s).length <= maxBodyBytes));
  const form = z.pipe(
    bounded(maxFormValues),
    z.array(z.tuple([z.string(), z.string()])).check(z.refine(fitsForm)),
  );
  const binary = z.pipe(
    bounded(maxBytes / 2),
    z.array(z.int().check(z.nonnegative(), z.maximum(255))),
  );
  const headers = z.optional(
    z.pipe(bounded(maxHeaders), z.array(z.tuple([z.string(), z.union([z.string(), binary])]))),
  );
  const raw = z.strictObject({
    ...base,
    format: z.literal(2),
    query: z.optional(z.string().check(z.regex(/^(?:\?[^#]+)?$/))),
    body: z.optional(
      z.union([
        text,
        form,
        z.strictObject({ unavailable: z.enum(["file", "unreadable", "limit"]) }),
      ]),
    ),
    requestHeaders: headers,
    responseHeaders: headers,
  });
  return {
    recording: z.strictObject({
      ...common,
      rows: bounded(maxRows),
    }),
    row: z.discriminatedUnion("format", [raw, legacy]),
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

export function parseRecordingWithSize(value: unknown): { recording: Recording; bytes: number } {
  const schema = archive();
  const result = schema.recording.safeParse(value);
  if (!result.success) throw new Error("Invalid recording");
  const { rows: input, ...header } = result.data;
  const rows: Row[] = [];
  // Charge each validated row once. The empty array already accounts for both brackets.
  let bytes = 2;
  for (const item of input) {
    const parsed = schema.row.safeParse(item);
    if (!parsed.success) throw new Error("Invalid recording");
    const row = parsed.data;
    const query = row.format === 2 ? (row.query ?? "") : "";
    if (
      row.origin === header.origin ||
      (row.origin ?? header.origin).length + row.path.length + query.length > 8192 ||
      detailed.some((field) => field in row && !header.fields.includes(field))
    )
      throw new Error("Invalid recording");
    bytes += jsonBytes(row) + (rows.length ? 1 : 0);
    if (bytes > maxBytes) throw new Error("Invalid recording");
    rows.push(row);
  }
  return { recording: { ...header, rows }, bytes: jsonBytes({ ...header, rows: [] }) + bytes - 2 };
}

export function parseRecording(value: unknown): Recording {
  return parseRecordingWithSize(value).recording;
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
