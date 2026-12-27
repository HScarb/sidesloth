import { parseUrl } from "@sidesloth/actions/url";
import type { ToolSet, ToolUIPart } from "ai";
import { toJSONSchema } from "zod/mini";
import { estimateTokens } from "./budget";
import type {
  ActRecord,
  AgentTab,
  AgentTabs,
  ChatMessage,
  ChatPart,
  PageContext,
  Source,
} from "./chat";
import { answered, isCall, numbered, pageContext, typedAddresses } from "./projection";
import { type Approval, type Choice, pageTools, type Settled } from "./tools/actions";
import {
  address,
  LEAST_READ_TOKENS,
  listResult,
  NO_ROOM,
  type PageText,
  passages,
} from "./tools/pages";
import { actOutput, LOOK } from "./tools/record";
import {
  type ActInput,
  changesPages,
  type OpenInput,
  type ReadInput,
  type SnapshotInput,
  TOOLS,
  type ToolType,
  toolName,
} from "./tools/table";

const MAX_CALLS = 8;
const TOO_MANY = "At most 8 calls per step.";
const DENIED_TAB = "User denied this tab. Do not retry.";
const WAITING =
  "Not run: an earlier call is waiting for the user. Ask again if it is still needed.";

const REQUEST = "tool-request_recording";
const READY = `Recording is ready. ${LOOK} Decide on new actions only after seeing it.`;
const UNAVAILABLE = "Recording unavailable. Do not retry or operate the page.";
const DECLINED = "User denied recording. Do not retry or operate the page.";

/** A recording request owns its whole step, even if it already has a result at recovery. */
export function isolateRecording(parts: ChatPart[]) {
  const last = parts.findLastIndex((p) => p.type === REQUEST);
  if (last < 0) return parts;
  const start = parts.slice(0, last).findLastIndex((p) => p.type === "step-start");
  const first = parts.findIndex((p, i) => i > start && p.type === REQUEST);
  const end = parts.findIndex((p, i) => i > last && p.type === "step-start");
  return parts.map((p, i): ChatPart => {
    if (i === first || (end >= 0 && i >= end) || !isCall(p) || answered(p)) return p;
    // No older unfinished call can be allowed to overtake the request either.
    const { type, toolCallId, input, callProviderMetadata } = p;
    return {
      type,
      toolCallId,
      input: input ?? {},
      state: "output-error",
      errorText: "Not run. Request recording in a separate step.",
      ...(callProviderMetadata && { callProviderMetadata }),
    };
  });
}

const DESCRIPTIONS = {
  request_recording:
    "Ask the user to start API recording on the first tab attached to this question, or to expand an active recording. Call alone, only for requested API research. Never retry a refusal.",
  list_tabs: "List open tabs in this window with their tabId, title, URL, load and access status.",
  read_tab:
    "Read a referenced or listed tab. Use a 1-based part (default 1) or query for relevant passages. Cite only the [numbers] returned.",
  snapshot:
    "See a tab as it is now: text, controls and what is filled in, near what is on screen. Each control has a ref such as a12 to use in act. " +
    "find: only lines with this text, anywhere on the page. ref: only what is inside that element. Without tabId: the tab you looked at last, or the first one the user attached.",
  act:
    "Operate the page in up to 20 steps, in order. Put all the steps you already know in one call. do: " +
    "click; fill (value replaces the text; the words of an option; true or false for a box or switch; YYYY-MM-DD for a date); " +
    "press (value: Enter, Escape, Tab, Space, ArrowDown, ...); hover; scroll (value: up, down, top, bottom); wait (value: text that must appear). " +
    "Returns each step's result and what changed: + new, - gone, ~ reads differently, = is there. It stops at the first failure. " +
    "Anything with an effect outside the page is confirmed by the user on the way: just call it, and do not ask first.",
  open_page:
    "Open a page in a background tab. to: the ref of a link, an address, or back. tabId: reuse a tab you opened. Then use snapshot or read_tab.",
};

/** The arguments a call should have had, for a model that got them wrong. */
const USAGE = {
  request_recording: "{}",
  list_tabs: "{}",
  read_tab: '{"tabId":12,"part":1} or {"tabId":12,"query":"words"}',
  snapshot: '{} or {"tabId":12} or {"find":"words"} or {"ref":"a12"}',
  act: '{"steps":[{"do":"fill","ref":"a12","value":"text"},{"do":"click","ref":"a13"}]}, do being click, fill, press, hover, scroll or wait',
  open_page: '{"to":"a12"} or {"to":"https://..."}',
};

/** Why a call's arguments were refused, and what they should look like. */
export function usageError(type: ToolType, input: unknown) {
  const name = toolName(type);
  const { error } = TOOLS[name].safeParse(input);
  const paths = [...new Set(error?.issues.map(({ path }) => path.join(".")) ?? [])].filter(Boolean);
  const which = paths.length ? `Wrong or missing: ${paths.slice(0, 5).join(", ")}. ` : "";
  return `Not run, the arguments are invalid. ${which}Use ${USAGE[name]}.`;
}

/** Without execute: the SDK only checks the arguments, and settle below does the rest in order. */
export const TOOL_SET: ToolSet = {
  list_tabs: { description: DESCRIPTIONS.list_tabs, inputSchema: TOOLS.list_tabs },
  read_tab: { description: DESCRIPTIONS.read_tab, inputSchema: TOOLS.read_tab },
  snapshot: { description: DESCRIPTIONS.snapshot, inputSchema: TOOLS.snapshot },
  act: { description: DESCRIPTIONS.act, inputSchema: TOOLS.act },
  open_page: { description: DESCRIPTIONS.open_page, inputSchema: TOOLS.open_page },
};

const WITH_RECORDING: ToolSet = {
  ...TOOL_SET,
  request_recording: {
    description: DESCRIPTIONS.request_recording,
    inputSchema: TOOLS.request_recording,
  },
};

/** Charge the actual descriptions and parameter schemas, not the Zod implementation. */
export function toolTokens(recording: boolean) {
  const tools = recording ? WITH_RECORDING : TOOL_SET;
  const definitions = Object.entries(tools).map(([name, tool]) => ({
    type: "function",
    function: {
      name,
      description: tool.description,
      parameters: toJSONSchema(TOOLS[name as keyof typeof TOOLS]),
    },
  }));
  return estimateTokens(JSON.stringify(definitions));
}

export function toolFailed(part: ChatPart) {
  if (!isCall(part)) return false;
  if (part.state === "output-error") return true;
  if (part.state !== "output-available" || part.type === "tool-list_tabs") return false;
  if (part.type === REQUEST) return part.output !== READY;
  if (typeof part.output !== "string") return true;
  // The steps start with their number; anything else says why there are none, or which failed.
  if (part.type === "tool-act") return !/^\d/.test(part.output);
  return !/^<page>$/m.test(part.output);
}

const isDenied = (p: ToolUIPart) => p.approval?.approved === false && !p.approval.isAutomatic;

export type Recording = { active: boolean; available: boolean };

type Options = {
  tabs: AgentTabs;
  recording?: Recording;
  /** The conversation, ending with the answer being written. */
  messages: readonly ChatMessage[];
  signal: AbortSignal;
};

/** One run only: re-inspect before every read, even if its snapshot is cached. */
export function agentTools({ tabs, messages, signal, recording }: Options) {
  const parts = messages.at(-1)?.parts ?? [];
  const user = messages.at(-2);
  const refs =
    user?.role === "user"
      ? user.parts.flatMap((p) => (p.type === "data-page" ? [p.data] : []))
      : [];
  const target = refs[0];
  let refused = parts.some(
    (p) =>
      p.type === REQUEST &&
      (p.state === "output-denied" || (p.state === "output-available" && toolFailed(p))),
  );
  const canAsk = () => target && recording?.available && !refused;
  const tools = () => (canAsk() ? WITH_RECORDING : TOOL_SET);
  const cache = new Map<number, PageText>();
  let sourcePart = parts.find((p) => p.type === "data-sources");
  const sources: Source[] = [...numbered(messages)];
  let tabPart = parts.find((p) => p.type === "data-tabs");
  const context: PageContext = { ...pageContext(messages) };
  let contextPart = parts.find((p) => p.type === "data-context");
  const approvals = new Map<string, Extract<ChatPart, { type: "data-approval" }>>();
  const records = new Map<string, ActRecord>();
  const skipped = new Set<number>();
  let room = Infinity;
  for (const p of parts) {
    if (p.type === "data-approval") approvals.set(p.data.toolCallId, p);
    if (p.type === "data-act") records.set(p.data.toolCallId, p.data);
    if (isCall(p) && !changesPages(p) && isDenied(p)) {
      const { tabId } = (p.input ?? {}) as Partial<ReadInput>;
      if (tabId) skipped.add(tabId);
    }
  }
  const earlier = messages.flatMap(({ parts }) =>
    parts.flatMap((p) => (p.type === "data-sources" ? p.data.map(({ url }) => url) : [])),
  );
  let save = async () => {};
  // Capture what the model saw before executing siblings: a list_tabs in
  // this same step must not redirect a read to a newly navigated page.
  const expected = new Map<string, { tabId: number; url: string }>();

  /** The model can use this page by its tabId from now on. */
  function seen(tab: AgentTab) {
    const known = tabPart?.data ?? [];
    const before = known.find(({ tabId }) => tabId === tab.tabId);
    cache.delete(tab.tabId);
    // The model asked for this tab before the page went elsewhere on its behalf.
    for (const wanted of expected.values()) if (wanted.tabId === tab.tabId) wanted.url = tab.url;
    if (before?.url === tab.url && before.title === tab.title) return;
    const data = before ? known.map((t) => (t === before ? tab : t)) : [...known, tab];
    tabPart = { type: "data-tabs", data };
  }

  const pages = pageTools({
    tabs,
    signal,
    refs,
    typed: typedAddresses(messages),
    context,
    records,
    seen,
    readSites: () =>
      [...earlier, ...sources.map(({ url }) => url), ...context.docs.map(({ url }) => url)].flatMap(
        (url) => parseUrl(url)?.origin ?? [],
      ),
    room: () => room,
    save: () => save(),
  });

  const seenUrl = (tabId: number) =>
    tabPart?.data.find((tab) => tab.tabId === tabId)?.url ??
    refs.find((tab) => tab.tabId === tabId)?.url ??
    context.docs.findLast((doc) => doc.tabId === tabId)?.url;

  async function inspect(id: string, tabId: number) {
    const url = expected.get(id)?.url ?? "";
    if (!url || signal.aborted) return undefined;
    const tab = await tabs.inspect(tabId);
    return tab?.tabId === tabId && address(tab.url) === address(url) ? tab : undefined;
  }

  /** Access the reader has to give, or a sleeping tab they have to load, before a page is read. */
  async function required(id: string, tabId: number): Promise<Approval | undefined> {
    const requested = approvals.get(id)?.data;
    if (requested && address(requested.url) !== address(expected.get(id)?.url ?? ""))
      expected.delete(id);
    const tab = await inspect(id, tabId);
    if (!tab || tab.access === "unsupported" || (tab.loaded && tab.access === "granted")) return;
    const { url, title } = tab;
    return { tabId, url, title, toolCallId: id, reason: tab.loaded ? "grant" : "load" };
  }

  async function list() {
    const result = listResult(await tabs.list());
    tabPart = { type: "data-tabs", data: result.listed };
    return result.output;
  }

  async function read(id: string, input: ReadInput) {
    const tab = await inspect(id, input.tabId);
    if (!tab) return "This tab has changed or is not listed.";
    if (!tab.loaded || tab.access !== "granted") return "Cannot read this page.";
    const cached = cache.get(tab.tabId);
    signal.throwIfAborted();
    const text =
      cached && address(cached.doc.url) === address(tab.url) ? cached : await tabs.read(tab);
    if (typeof text === "string") return text;
    if (address(text.doc.url) !== address(tab.url)) return "This tab has changed.";
    cache.set(tab.tabId, text);
    return passages(text, input, sources, room);
  }

  async function look(id: string, tabId: number, input: SnapshotInput) {
    const tab = await inspect(id, tabId);
    if (!tab) return "This tab has changed or is not listed. Use list_tabs.";
    if (!tab.loaded || tab.access !== "granted") return "Cannot read this page.";
    return pages.snapshot(tab, input);
  }

  /** Runs one call as far as it goes without the reader. */
  async function run(part: ToolUIPart, choice?: Choice): Promise<Settled> {
    const id = part.toolCallId;
    if (part.type === REQUEST) {
      if (!target || !TOOLS.request_recording.safeParse(part.input).success)
        return { output: UNAVAILABLE };
      if (part.state === "approval-responded") {
        const asked = choice?.approval;
        if (
          choice?.answer === "allow" &&
          recording?.active &&
          asked?.reason === "recording" &&
          asked.tabId === target.tabId &&
          asked.url === target.url
        )
          return { output: READY };
        refused = true;
        return part.approval.approved ? { output: UNAVAILABLE } : { denied: true };
      }
      if (!canAsk()) return { output: UNAVAILABLE };
      return {
        ask: { ...target, toolCallId: id, reason: "recording", upgrade: !!recording?.active },
      };
    }
    if (part.type === "tool-act") return pages.act(id, part.input as ActInput, choice);
    if (part.type === "tool-open_page") return pages.open(id, part.input as OpenInput, choice);
    if (part.type === "tool-list_tabs") return { output: await list() };
    if (choice && choice.answer !== "allow") return { denied: true };
    const tabId =
      part.type === "tool-read_tab"
        ? (part.input as ReadInput).tabId
        : pages.defaultTab(part.input as SnapshotInput);
    if (tabId === undefined) return { output: "There is no tab to look at. Use list_tabs." };
    if (skipped.has(tabId)) return { denied: true };
    const url = expected.has(id) ? undefined : seenUrl(tabId);
    if (url && part.type === "tool-snapshot") expected.set(id, { tabId, url });
    const ask = await required(id, tabId);
    if (ask) return { ask };
    if (room < LEAST_READ_TOKENS) return { output: NO_ROOM };
    return {
      output:
        part.type === "tool-read_tab"
          ? await read(id, part.input as ReadInput)
          : await look(id, tabId, part.input as SnapshotInput),
    };
  }

  function choiceOf(part: ToolUIPart): Choice | undefined {
    const approval = approvals.get(part.toolCallId);
    if (part.state !== "approval-responded" || !approval) return undefined;
    const { approved, reason } = part.approval;
    return {
      approval: approval.data,
      answer: approved ? "allow" : reason === "self" ? "self" : "deny",
    };
  }

  async function settled(part: ToolUIPart, nth: number, skip?: string): Promise<ToolUIPart> {
    const { type, toolCallId, input, title, callProviderMetadata } = part;
    const call = {
      type,
      toolCallId,
      input,
      ...(title && { title }),
      ...(callProviderMetadata && { callProviderMetadata }),
    };
    const denied = (reason?: string): ToolUIPart => ({
      ...call,
      state: "output-denied",
      approval: {
        id: crypto.randomUUID(),
        approved: false,
        ...(reason && { reason, isAutomatic: true }),
      },
    });
    if (nth > MAX_CALLS) return denied(TOO_MANY);
    if (skip) return { ...call, state: "output-available", output: skip };
    const choice = choiceOf(part);
    const result = await run(part, choice).catch((error: unknown): null => {
      if (signal.aborted) throw error;
      return null;
    });
    signal.throwIfAborted();
    if (!result) {
      // What was begun on a page may have been done: "failed" would invite another try.
      const record = changesPages(part) ? records.get(toolCallId) : undefined;
      if (record) return { ...call, state: "output-available", output: actOutput(record) };
      return { ...call, state: "output-error", errorText: "Tool failed." };
    }
    if ("denied" in result) {
      if (type === REQUEST && part.state === "approval-responded") {
        const upgrade = choice?.approval.reason === "recording" && choice.approval.upgrade;
        const reason = upgrade ? `User denied the upgrade. Do not retry. ${LOOK}` : DECLINED;
        return {
          ...call,
          state: "output-denied",
          approval: { id: part.approval.id, approved: false, reason },
        };
      }
      return denied(choice ? undefined : DENIED_TAB);
    }
    if ("ask" in result) {
      approvals.set(toolCallId, { type: "data-approval", data: result.ask });
      return { ...call, state: "approval-requested", approval: { id: crypto.randomUUID() } };
    }
    room -= estimateTokens(result.output);
    return { ...call, state: "output-available", output: result.output };
  }

  /**
   * Answers every call that has no result yet, one after the other. Runs after
   * each model step, and first of all when a stopped run is taken up again.
   */
  async function settle(original: ChatPart[], store: (parts: ChatPart[]) => Promise<void>) {
    let current = original;
    save = () => store(current);
    const open = (p: ChatPart): p is ToolUIPart =>
      isCall(p) && !answered(p) && p.state !== "input-streaming";
    let nth = 0;
    // Rebuild the barrier from checkpoints too. A snapshot in the action's own
    // batch has not reached the model, so it cannot authorize that action.
    let blocked = false;
    let viewed = !recording?.active;
    let fresh = viewed;
    const queue = original.flatMap((p) => {
      if (p.type === "step-start") {
        nth = 0;
        fresh = viewed;
      }
      if (!isCall(p)) return [];
      nth++;
      if (p.type === REQUEST) {
        // A declined upgrade still has the earlier recording, unlike an initial refusal.
        blocked ||=
          !recording?.active ||
          (p.state === "output-denied" && p.approval.reason === DECLINED) ||
          (p.state === "output-available" && toolFailed(p));
        fresh = viewed = false;
      }
      if (
        !viewed &&
        p.type === "tool-snapshot" &&
        p.state === "output-available" &&
        String(p.output).startsWith(`Tab ${target?.tabId},`) &&
        !toolFailed(p)
      )
        viewed = true;
      if (!open(p)) return [];
      const needsView =
        changesPages(p) || (p.type === "tool-snapshot" && (p.input as SnapshotInput).ref);
      let skip: string | undefined;
      if (changesPages(p) && blocked) skip = UNAVAILABLE;
      else if (needsView && !fresh) skip = LOOK;
      return [{ part: p, nth, skip }];
    });
    for (const { part } of queue) {
      expected.delete(part.toolCallId);
      const { tabId } = (part.input ?? {}) as Partial<ReadInput>;
      const url = tabId && !changesPages(part) ? seenUrl(tabId) : undefined;
      if (tabId && url) expected.set(part.toolCallId, { tabId, url });
    }
    let asked: ToolUIPart | undefined;
    for (const { part, nth, skip } of queue) {
      signal.throwIfAborted();
      // Nothing overtakes an action, and no action is taken ahead of an answer.
      const waits = !!asked && (changesPages(asked) || changesPages(part));
      const next = await settled(part, nth, waits ? WAITING : skip);
      if (next.state === "approval-requested") asked ??= part;
      current = current.map((p) => (open(p) && p.toolCallId === part.toolCallId ? next : p));
      await store(current);
    }
    return current;
  }

  let recordParts = new Map<ActRecord, ChatPart>();
  function annotate(written: ChatPart[]) {
    // Subscription patches compare part identity; never copy the whole source list per token.
    const result: ChatPart[] = [];
    if (tabPart) result.push(tabPart);
    if (sources.length !== (sourcePart?.data.length ?? 0))
      sourcePart = { type: "data-sources", data: [...sources] };
    if (sourcePart) result.push(sourcePart);
    const { docs, sites, opened } = context;
    const kept = contextPart?.data;
    if (
      kept
        ? kept.docs !== docs || kept.sites !== sites || kept.opened !== opened
        : docs.length + opened.length
    )
      contextPart = { type: "data-context", data: { ...context } };
    if (contextPart) result.push(contextPart);
    const drawn = new Map<ActRecord, ChatPart>();
    for (const p of written) {
      if (
        ["data-tabs", "data-sources", "data-context", "data-approval", "data-act"].includes(p.type)
      )
        continue;
      result.push(p);
      if (!isCall(p)) continue;
      const record = records.get(p.toolCallId);
      if (record) {
        const part: ChatPart = recordParts.get(record) ?? { type: "data-act", data: record };
        drawn.set(record, part);
        result.push(part);
      }
      const approval = p.state === "approval-requested" && approvals.get(p.toolCallId);
      if (approval) result.push(approval);
    }
    recordParts = drawn;
    return result;
  }
  /** Tokens the next step's results may add. */
  const setRoom = (tokens: number) => {
    room = tokens;
  };
  return { settle, annotate, sources, setRoom, tools };
}
