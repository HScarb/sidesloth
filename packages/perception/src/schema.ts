// Boundary check for what reader.js hands back through executeScript; the
// side panel never trusts the page's isolated world without it.
import * as z from "zod/mini";
import type { ReadResult, TextAnchor } from "./types";

const anchor = z.object({ start: z.string(), end: z.string() });

const chunk = z.object({
  id: z.string(),
  headings: z.array(z.string()),
  text: z.string(),
  anchor,
});

const pageDoc = z.object({
  snapshotId: z.string(),
  url: z.string(),
  title: z.string(),
  lang: z.nullable(z.string()),
  byline: z.nullable(z.string()),
  published: z.nullable(z.string()),
  chunks: z.array(chunk),
  chars: z.number(),
  scope: z.enum(["full", "main-subtree", "text-fallback"]),
  truncated: z.boolean(),
  restriction: z.optional(z.enum(["folded", "login"])),
});

export const anchorSchema: z.ZodMiniType<TextAnchor> = anchor;

export const readResultSchema: z.ZodMiniType<ReadResult> = z.union([
  z.object({ ok: z.literal(true), doc: pageDoc }),
  z.object({ ok: z.literal(false), reason: z.literal("empty") }),
]);
