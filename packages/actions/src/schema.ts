// Boundary check for what actor.js hands back through executeScript.
import * as z from "zod/mini";
import type { Failure, Located, Performed, Prepared, Pulse, View } from "./types";

const lines = z.array(z.tuple([z.string(), z.number()]));
export const viewSchema: z.ZodMiniType<View> = z.object({
  url: z.string(),
  title: z.string(),
  lines,
  screen: z.tuple([z.number(), z.number()]),
  above: z.number(),
  below: z.number(),
});

const failure: z.ZodMiniType<Failure> = z.object({
  ok: z.literal(false),
  error: z.enum([
    "gone",
    "changed",
    "hidden",
    "disabled",
    "covered",
    "asleep",
    "read-only",
    "not-fillable",
    "no-option",
    "bad-value",
    "no-ref",
    "bad-key",
    "bad-scroll",
    "user",
  ]),
  detail: z.array(z.string()),
});
const text = z.string();
const flag = z.boolean();
const form = z.object({
  method: text,
  action: text,
  search: flag,
  enter: flag,
  button: text,
  fields: z.array(z.tuple([text, text])),
});
const facts = z.object({
  role: text,
  name: text,
  tag: text,
  secret: flag,
  file: flag,
  disabled: flag,
  text: z.nullable(z.enum(["line", "area", "editor"])),
  link: z.nullable(text),
  newTab: flag,
  submitter: flag,
  expands: flag,
  picking: flag,
  form: z.nullable(form),
  row: text,
  money: text,
  card: flag,
});

export const viewResult = z.union([failure, viewSchema]);
export const locatedSchema: z.ZodMiniType<Located> = z.union([
  z.object({ ok: z.literal(true), at: z.tuple([z.number(), z.number()]) }),
  failure,
]);
export const preparedSchema: z.ZodMiniType<Prepared> = z.union([
  z.object({ ok: z.literal(true), facts, before: lines }),
  failure,
]);
export const performedSchema: z.ZodMiniType<Performed> = z.union([
  z.object({
    ok: z.literal(true),
    was: z.optional(text),
    open: z.optional(text),
    edge: z.optional(flag),
  }),
  failure,
]);
export const pulseSchema: z.ZodMiniType<Pulse> = z.object({
  mutations: z.number(),
  moving: flag,
  blocked: flag,
  submitted: flag,
  touched: flag,
  value: z.nullable(text),
  invalid: z.array(text),
});
