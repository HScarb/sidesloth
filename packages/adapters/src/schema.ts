// Boundary check for what the caption scripts hand back. captions.js runs
// in the page's own world, so the page could forge its result.
import * as z from "zod/mini";
import type { CaptionsResult } from "./types";

const seconds = z.number().check(z.nonnegative());

export const captionsResultSchema: z.ZodMiniType<CaptionsResult> = z.union([
  z.object({
    ok: z.literal(true),
    captions: z.object({
      title: z.string(),
      lang: z.nullable(z.string()),
      cues: z
        .array(z.object({ start: seconds, end: seconds, text: z.string().check(z.minLength(1)) }))
        .check(z.minLength(1)),
      isPrivate: z.boolean(),
    }),
  }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(["no-captions", "login-required", "ad", "changed", "unavailable"]),
  }),
]);
