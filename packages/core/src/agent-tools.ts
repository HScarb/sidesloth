import type { StepRequest } from "@sidesloth/llm";
import { type ToolUIPart, tool } from "ai";
import * as z from "zod/mini";
import { cutToTokens, estimateTokens } from "./budget";
import type { AgentTab, AgentTabs, ChatPart, PageRef, Source } from "./chat";
import { type Numbered, numberChunks, toCitation } from "./citations";
import { isCall } from "./projection";
import { fence } from "./prompts";
import { buildIndex, retrieve } from "./retrieval";
import { packGroups } from "./summarize";
import { clock } from "./video";

const MAX_LIST_CHARS = 16_000;
/** Everything one read_tab returns. It stays in the conversation, so it is kept small when made. */
const MAX_READ_TOKENS = 4000;
const PART_TOKENS = 3000;
const OUTLINE_TOKENS = 500;
/** Below this a result says too little to be worth a call. */
const LEAST_READ_TOKENS = 1000;
const NO_ROOM =
  "There is no room left in this answer to read more. Answer from what you have read, say what you did not get to, and that the reader can ask you to go on.";
const TRUNCATED = "\n[truncated]";
const END = "\n</page>";
const MAX_CALLS = 8;
const readInput = z.strictObject({
  tabId: z.int().check(z.positive()),
  part: z.optional(z.int().check(z.positive())),
  query: z.optional(z.string().check(z.minLength(1))),
});
type ReadInput = z.infer<typeof readInput>;
export function toolFailed(part: ChatPart) {
  return (
    isCall(part) &&
    (part.state === "output-error" ||
      (part.type === "tool-read_tab" &&
        part.state === "output-available" &&
        (typeof part.output !== "string" || !/^<page>$/m.test(part.output))))
  );
}
const listInput = z.strictObject({});
export function validCall(part: ToolUIPart) {
  if (part.state === "input-streaming") return false;
  return (part.type === "tool-list_tabs" ? listInput : readInput).safeParse(part.input).success;
}
const address = (url: string) => url.split("#", 1)[0];

function visibleUrl(tab: AgentTab) {
  try {
    const url = new URL(tab.url);
    if (url.origin === "null") return url.protocol;
    return url.origin + url.pathname + (tab.access === "granted" ? url.search + url.hash : "");
  } catch {
    return "";
  }
}

function listResult(tabs: AgentTab[]) {
  const listed: AgentTab[] = [];
  let output = "<page>";
  for (const tab of tabs) {
    const granted = tab.access === "granted";
    const url = visibleUrl(tab);
    const line = `\n${fence(JSON.stringify({ tabId: tab.tabId, title: tab.title, url, loaded: tab.loaded, granted }))}`;
    if (output.length + line.length + TRUNCATED.length + END.length > MAX_LIST_CHARS) {
      output += TRUNCATED;
      break;
    }
    listed.push(tab);
    output += line;
  }
  return { listed, output: output + END };
}

type Snapshot = Exclude<Awaited<ReturnType<AgentTabs["read"]>>, string>;
/** One line a part: the headings in it, or how it starts, and its size. */
function outline(parts: Numbered[][]) {
  const lines = parts.map((part, index) => {
    const titles = new Set(part.flatMap(({ chunk }) => chunk.headings.at(-1) ?? []));
    const label = [...titles].join(" · ") || (part[0]?.chunk.text ?? "").replace(/\s+/g, " ");
    const size = part.reduce((sum, { chunk }) => sum + estimateTokens(chunk.text), 0);
    const room = Math.floor(OUTLINE_TOKENS / parts.length) - 8;
    return `${index + 1}. ${cutToTokens(fence(label), Math.min(room, 60))} (~${size} tokens)`;
  });
  return `\nContents of all parts:\n${lines.join("\n")}`;
}

async function passages(
  { doc, documentId }: Snapshot,
  { tabId, part = 1, query }: ReadInput,
  sources: Source[],
  room: number,
) {
  const chunks = numberChunks([doc]);
  const groups = query ? null : packGroups(chunks, PART_TOKENS);
  const selected = groups
    ? groups[part - 1]
    : retrieve(await buildIndex(chunks), chunks, query ?? "");
  if (!selected?.length) return groups ? "No such part." : "No matching passages.";
  let output = groups && groups.length > 1 && part === 1 ? outline(groups) : "";
  let left = Math.min(room, MAX_READ_TOKENS) - estimateTokens(output) - 40;
  let shown = 0;
  for (const passage of selected) {
    const { chunk } = passage;
    // A reloaded page is another document: its passages get new numbers, or a click would look in the old one.
    const source = sources.find(
      (s) =>
        s.snapshotId === doc.snapshotId && s.chunkId === chunk.id && s.documentId === documentId,
    );
    const label = source?.label ?? sources.length + 1;
    const content = `\n[${label}] ${chunk.time ? `(${clock(chunk.time.start)}) ` : ""}${fence(chunk.text)}`;
    const size = estimateTokens(content);
    // A passage is given whole, unless it is longer than a result by itself.
    if (size > left && shown) {
      if (groups) output += TRUNCATED;
      break;
    }
    if (!source)
      sources.push({ ...toCitation({ ...passage, label }), tabId, documentId, title: doc.title });
    shown++;
    output += size > left ? cutToTokens(content, left) + TRUNCATED : content;
    left -= size;
  }
  const head = groups
    ? `Part ${part} of ${groups.length}`
    : `Showing the best ${shown} of ${selected.length} passages`;
  return `${head}\n<page>${output}${END}`;
}

/** One run only: re-inspect before every read, even if its snapshot is cached. */
export function agentTools(
  tabs: AgentTabs,
  parts: ChatPart[],
  signal: AbortSignal,
  refs: PageRef[],
  numbered: readonly Source[],
) {
  const cache = new Map<number, Snapshot>();
  let sourcePart = parts.find((p) => p.type === "data-sources");
  const sources = [...numbered];
  let tabPart = parts.find((p) => p.type === "data-tabs");
  const approvals = new Map<string, Extract<ChatPart, { type: "data-approval" }>>();
  const skipped = new Set<number>();
  let room = Infinity;
  for (const p of parts) {
    if (p.type === "data-approval") approvals.set(p.data.toolCallId, p);
    if (p.type === "tool-read_tab" && p.approval?.approved === false && !p.approval.isAutomatic) {
      const input = readInput.safeParse(p.input);
      if (input.success) skipped.add(input.data.tabId);
    }
  }

  // Capture what the model saw before executing siblings: a list_tabs in
  // this same step must not redirect a read to a newly navigated page.
  const expected = new Map<string, string>();
  async function inspect(id: string, tabId: number) {
    const seen = expected.get(id);
    if (!seen || signal.aborted) return undefined;
    const tab = await tabs.inspect(tabId);
    return tab?.tabId === tabId && address(tab.url) === address(seen) ? tab : undefined;
  }

  async function required(id: string, input: unknown) {
    expected.delete(id);
    const parsed = readInput.safeParse(input);
    if (!parsed.success) return false;
    const seen =
      tabPart?.data.find((tab) => tab.tabId === parsed.data.tabId) ??
      refs.find((tab) => tab.tabId === parsed.data.tabId);
    const requested = approvals.get(id)?.data;
    if (!seen || (requested && address(requested.url) !== address(seen.url))) return false;
    expected.set(id, seen.url);
    const tab = await inspect(id, parsed.data.tabId);
    if (!tab || tab.access === "unsupported" || (tab.loaded && tab.access === "granted"))
      return false;
    const { tabId, url, title } = tab;
    approvals.set(id, {
      type: "data-approval",
      data: { tabId, url, title, toolCallId: id, reason: tab.loaded ? "grant" : "load" },
    });
    return true;
  }

  // On recovery only complete inputs are eligible. SDK revalidates them
  // against the tool schemas before running any approved call.
  async function recover(original: ChatPart[]) {
    const result: ChatPart[] = [];
    let count = 0;
    for (const p of original) {
      if (p.type === "step-start") count = 0;
      if (isCall(p)) count++;
      if (
        !isCall(p) ||
        !(
          p.state === "input-available" ||
          (p.state === "approval-responded" && p.approval.approved)
        )
      ) {
        result.push(p);
        continue;
      }
      const id = crypto.randomUUID();
      if (count > MAX_CALLS)
        result.push({
          ...p,
          state: "output-denied",
          approval: { id, approved: false, reason: "At most 8 calls per step." },
        });
      else if (p.type === "tool-read_tab" && (await required(p.toolCallId, p.input)))
        result.push({ ...p, state: "approval-requested", approval: { id } });
      else
        result.push({
          ...p,
          state: "approval-responded",
          approval: p.approval ?? { id, approved: true },
        });
    }
    return result;
  }

  const tools: StepRequest["tools"] = {
    list_tabs: tool({
      description:
        "List open tabs in this window with their tabId, title, URL, load and access status.",
      inputSchema: listInput,
      execute: async () => {
        signal.throwIfAborted();
        const result = listResult(await tabs.list());
        tabPart = { type: "data-tabs", data: result.listed };
        return result.output;
      },
    }),
    read_tab: tool({
      description:
        "Read a referenced or listed tab. Use a 1-based part (default 1) or query for relevant passages. Cite only the [numbers] returned.",
      inputSchema: readInput,
      execute: async (input, { toolCallId }) => {
        const tab = await inspect(toolCallId, input.tabId);
        if (!tab) return "This tab has changed or is not listed.";
        if (!tab.loaded || tab.access !== "granted" || skipped.has(tab.tabId))
          return "Cannot read this page.";
        const cached = cache.get(tab.tabId);
        signal.throwIfAborted();
        const snapshot =
          cached && address(cached.doc.url) === address(tab.url) ? cached : await tabs.read(tab);
        if (typeof snapshot === "string") return snapshot;
        if (address(snapshot.doc.url) !== address(tab.url)) return "This tab has changed.";
        cache.set(tab.tabId, snapshot);
        if (room < LEAST_READ_TOKENS) return NO_ROOM;
        const output = await passages(snapshot, input, sources, room);
        room -= estimateTokens(output);
        return output;
      },
    }),
  };

  function policy(initial: ToolUIPart[]): StepRequest["toolApproval"] {
    const resumed = new Set(initial.map((p) => p.toolCallId));
    let count = 0;
    return async ({ toolCall }) => {
      const { toolCallId, toolName, input } = toolCall;
      if (resumed.delete(toolCallId)) return;
      if (++count > MAX_CALLS) return { type: "denied", reason: "At most 8 calls per step." };
      if (toolName !== "read_tab") return;
      const parsed = readInput.safeParse(input);
      if (parsed.success && skipped.has(parsed.data.tabId))
        return { type: "denied", reason: "User denied this tab. Do not retry." };
      if (await required(toolCallId, input)) return "user-approval";
    };
  }

  function annotate(written: ChatPart[]) {
    // Subscription patches compare part identity; never copy the whole source list per token.
    const result: ChatPart[] = [];
    if (tabPart) result.push(tabPart);
    if (sources.length !== (sourcePart?.data.length ?? 0))
      sourcePart = { type: "data-sources", data: [...sources] };
    if (sourcePart) result.push(sourcePart);
    for (const p of written) {
      if (p.type === "data-tabs" || p.type === "data-sources" || p.type === "data-approval")
        continue;
      result.push(p);
      if (!isCall(p) || p.state !== "approval-requested") continue;
      const approval = approvals.get(p.toolCallId);
      if (approval) result.push(approval);
    }
    return result;
  }
  /** Tokens the next step's results may add. */
  const setRoom = (tokens: number) => {
    room = tokens;
  };
  return { tools, policy, recover, annotate, sources, setRoom };
}
