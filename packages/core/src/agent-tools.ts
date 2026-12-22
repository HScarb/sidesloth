import type { StepRequest } from "@sidesloth/llm";
import { type ToolUIPart, tool } from "ai";
import * as z from "zod/mini";
import type { AgentTab, AgentTabs, ChatPart, PageRef, Source } from "./chat";
import { numberChunks, toCitation } from "./citations";
import { isCall } from "./projection";
import { fence } from "./prompts";
import { buildIndex, retrieve } from "./retrieval";
import { packGroups } from "./summarize";
import { clock } from "./video";

const MAX_RESULT = 16_000;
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
    if (output.length + line.length + TRUNCATED.length + END.length > MAX_RESULT) {
      output += TRUNCATED;
      break;
    }
    listed.push(tab);
    output += line;
  }
  return { listed, output: output + END };
}

type Snapshot = Exclude<Awaited<ReturnType<AgentTabs["read"]>>, string>;
async function passages(
  { doc, documentId }: Snapshot,
  { tabId, part = 1, query }: ReadInput,
  sources: Source[],
) {
  const chunks = numberChunks([doc]);
  const groups = query ? null : packGroups(chunks, 3000);
  const selected = groups
    ? groups[part - 1]
    : retrieve(await buildIndex(chunks), chunks, query ?? "");
  if (!selected?.length) return groups ? "No such part." : "No matching passages.";
  let output = `${groups ? `Part ${part} of ${groups.length}\n` : ""}<page>`;
  for (const passage of selected) {
    const { chunk } = passage;
    const source = sources.find((s) => s.snapshotId === doc.snapshotId && s.chunkId === chunk.id);
    const label = source?.label ?? sources.length + 1;
    const prefix = `\n[${label}] `;
    const room = MAX_RESULT - output.length - TRUNCATED.length - END.length - prefix.length;
    if (room <= 0) {
      output += TRUNCATED;
      break;
    }
    if (!source)
      sources.push({ ...toCitation({ ...passage, label }), tabId, documentId, title: doc.title });
    const content = (chunk.time ? `(${clock(chunk.time.start)}) ` : "") + fence(chunk.text);
    output += prefix + content.slice(0, room);
    if (content.length > room) {
      output += TRUNCATED;
      break;
    }
  }
  return output + END;
}

/** One run only: re-inspect before every read, even if its snapshot is cached. */
export function agentTools(
  tabs: AgentTabs,
  parts: ChatPart[],
  signal: AbortSignal,
  refs: PageRef[],
) {
  const cache = new Map<number, Snapshot>();
  let sourcePart = parts.find((p) => p.type === "data-sources");
  const sources = [...(sourcePart?.data ?? [])];
  let tabPart = parts.find((p) => p.type === "data-tabs");
  const approvals = new Map<string, Extract<ChatPart, { type: "data-approval" }>>();
  const skipped = new Set<number>();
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
        if (typeof snapshot === "string") return snapshot.slice(0, MAX_RESULT);
        if (address(snapshot.doc.url) !== address(tab.url)) return "This tab has changed.";
        cache.set(tab.tabId, snapshot);
        return passages(snapshot, input, sources);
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
  return { tools, policy, recover, annotate, sources };
}
