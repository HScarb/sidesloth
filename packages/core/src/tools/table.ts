// The one list of Agent tools: what they are called and what they take. The
// panel and the stored chats check against it without loading the AI SDK.
import * as z from "zod/mini";

const REF = /^[a-z]{1,2}\d{1,5}$/;
const ref = z.string().check(z.regex(REF));
const tabId = z.int().check(z.positive());

export const listInput = z.strictObject({});
export const readInput = z.strictObject({
  tabId,
  part: z.optional(z.int().check(z.positive())),
  query: z.optional(z.string().check(z.minLength(1))),
});
export const snapshotInput = z.strictObject({
  tabId: z.optional(tabId),
  find: z.optional(z.string().check(z.minLength(1), z.maxLength(100))),
  ref: z.optional(ref),
});
export const actInput = z.strictObject({
  steps: z
    .array(
      z.strictObject({
        do: z.enum(["click", "fill", "press", "hover", "scroll", "wait"]),
        ref: z.optional(ref),
        value: z.optional(z.string().check(z.maxLength(4000))),
      }),
    )
    .check(z.minLength(1), z.maxLength(20)),
});
export const openInput = z.strictObject({
  to: z.string().check(z.minLength(1), z.maxLength(2000)),
  tabId: z.optional(tabId),
});
export type ReadInput = z.infer<typeof readInput>;
export type SnapshotInput = z.infer<typeof snapshotInput>;
export type ActInput = z.infer<typeof actInput>;
export type OpenInput = z.infer<typeof openInput>;

export const TOOLS = {
  list_tabs: listInput,
  read_tab: readInput,
  snapshot: snapshotInput,
  act: actInput,
  open_page: openInput,
  request_recording: z.strictObject({}),
} as const;
export type ToolName = keyof typeof TOOLS;
export type ToolType = `tool-${ToolName}`;
export const TOOL_TYPES = Object.keys(TOOLS).map((name) => `tool-${name}`) as ToolType[];

export const isToolType = (type: string): type is ToolType =>
  (TOOL_TYPES as string[]).includes(type);
export const toolName = (type: string) => type.slice(5) as ToolName;
export const validInput = (part: { type: string; input?: unknown }) =>
  isToolType(part.type) && TOOLS[toolName(part.type)].safeParse(part.input).success;

/** They may leave something behind, so they are never run twice and never run early. */
export const changesPages = ({ type }: { type: string }) =>
  type === "tool-act" || type === "tool-open_page";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const unwrap = (value: unknown) =>
  typeof value === "string" ? value.replace(/^\s*\[([a-z]{1,2}\d{1,5})\]\s*$/, "$1") : value;
const number = (value: unknown) =>
  typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;

function parsed(value: unknown) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/** Small models put brackets around a ref and quotes around everything. The spelling is mended, never the meaning. */
export function repairInput(name: string, text: string): string | null {
  const input = parsed(text);
  if (!(name in TOOLS) || name === "request_recording" || !isRecord(input)) return null;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === null) continue;
    if (key === "tabId" || key === "part") result[key] = number(value);
    else if (key === "ref" || key === "to") result[key] = unwrap(value);
    else if (key === "steps") {
      const steps = parsed(value);
      result[key] = (Array.isArray(steps) ? steps : [steps]).map((step) =>
        isRecord(step)
          ? Object.fromEntries(
              Object.entries(step).flatMap(([k, v]) => {
                if (v === null) return [];
                if (k === "ref") return [[k, unwrap(v)]];
                return [[k, k === "value" && typeof v !== "string" ? String(v) : v]];
              }),
            )
          : step,
      );
    } else result[key] = value;
  }
  return JSON.stringify(result);
}
