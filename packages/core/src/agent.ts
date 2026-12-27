import type { CallRecord, Llm } from "@sidesloth/llm";
import type { ToolSet, ToolUIPart, UIMessage } from "ai";
import {
  agentTools,
  isolateRecording,
  type Recording,
  toolTokens,
  usageError,
} from "./agent-tools";
import { agentBudget } from "./budget";
import type { AgentTabs, ChatMessage, ChatPart, Source, StateSource, TurnState } from "./chat";
import { createCitationRewriter } from "./citations";
import type { Files } from "./files";
import { completedParts, contextFor, isCall, stripProviderState } from "./projection";
import { agentSystem, recordingEvidence, VIDEO_CONTEXT_RULE, withInstructions } from "./prompts";
import { repairInput, type ToolType, validInput } from "./tools/table";
import type { OutputLang } from "./types";

const MAX_STEPS = 20;
const DEADLINE_MS = 10 * 60_000;

type AgentRequest = {
  messages: ChatMessage[];
  llm: Llm;
  tabs: AgentTabs;
  signal: AbortSignal;
  outputLang: OutputLang;
  instructions?: string;
  /** The model's context window when known. */
  contextTokens?: number;
  /** The model this run calls; its own reasoning and provider state go back to it. */
  source?: StateSource;
  /** What is in the attached files. */
  files?: Files;
  /** Returns newly authorized recording data once per model step. */
  evidence?: () => string | undefined;
  /** A complete frozen batch for step zero only, with no retry. */
  oneShot?: boolean;
  videoSummary?: string;
  recording?: Recording;
  update(parts: ChatPart[], calls: CallRecord[], checkpoint: boolean): Promise<void>;
};

/** Asking for the same thing and getting the same answer this often leads nowhere. */
const SAME_RESULT = 3;

/** A call whose arguments cannot be used still gets an answer, so that the model can correct it. */
function checked(p: UIMessage["parts"][number], tools: ToolSet): ToolUIPart | undefined {
  const { type: name } = p;
  if (!isCall(p)) {
    if (!("toolCallId" in p) || p.state !== "output-error") return undefined;
    const missing = "toolName" in p ? p.toolName : name.slice(5);
    return {
      type: missing === "request_recording" ? "tool-request_recording" : "tool-list_tabs",
      toolCallId: p.toolCallId,
      state: "output-error",
      input: {},
      errorText: `There is no tool called ${missing}. The tools are ${Object.keys(tools).join(", ")}.`,
    };
  }
  if (p.state === "input-streaming" || validInput(p)) return p;
  const { type, toolCallId, callProviderMetadata } = p;
  const given = p.input ?? ("rawInput" in p ? p.rawInput : undefined);
  return {
    type,
    toolCallId,
    state: "output-error",
    input: given && typeof given === "object" ? given : {},
    errorText: usageError(type as ToolType, given),
    ...(callProviderMetadata && { callProviderMetadata }),
  };
}

/** list_tabs and read_tab do no harm by being repeated, and the step limit ends them. */
const COUNTED = ["tool-snapshot", "tool-act", "tool-open_page"];
/** The last calls all asked for the same and got the same. */
function isStuck(parts: ChatPart[]) {
  const calls = parts.filter(isCall).slice(-SAME_RESULT);
  const results = calls.map((p) =>
    JSON.stringify([p.type, p.input, "output" in p ? p.output : p.state]),
  );
  return (
    calls.length === SAME_RESULT &&
    new Set(results).size === 1 &&
    COUNTED.includes(calls[0]?.type ?? "")
  );
}

/**
 * Some local servers call every tool call "call_0". What was done is kept by
 * id, so one that this answer has already used gets a new one.
 */
function uniqueIds(parts: ChatPart[], base: readonly ChatPart[], step: number) {
  const used = new Set(base.filter(isCall).map((p) => p.toolCallId));
  if (!parts.some((p) => isCall(p) && used.has(p.toolCallId))) return parts;
  return parts.map((p) =>
    isCall(p) && used.has(p.toolCallId) ? { ...p, toolCallId: `${p.toolCallId}-${step}` } : p,
  );
}

// SDK snapshots repeat the entire text. Rewrite only its new suffix.
function stepReader(sources: Source[], tools: ToolSet) {
  const stable = new Map<number, ChatPart>();
  const labels = new Set<number>();
  const texts = new Map<
    number,
    { size: number; shown: string; rewrite: ReturnType<typeof createCitationRewriter> }
  >();
  return (parts: UIMessage["parts"]) => {
    for (let i = labels.size; i < sources.length; i++) labels.add(sources[i]?.label ?? i + 1);
    const written: ChatPart[] = [];
    for (const [i, p] of parts.entries()) {
      const previous = stable.get(i);
      if (previous) {
        written.push(previous);
        continue;
      }
      if (p.type === "text") {
        const t = texts.get(i) ?? { size: 0, shown: "", rewrite: createCitationRewriter(labels) };
        t.shown += t.rewrite.push(p.text.slice(t.size));
        if (p.state !== "streaming") t.shown += t.rewrite.flush();
        t.size = p.text.length;
        texts.set(i, t);
        written.push({
          type: "text",
          text: t.shown,
          state: p.state,
          ...(p.providerMetadata && { providerMetadata: p.providerMetadata }),
        });
      } else if (p.type === "reasoning") {
        if (p.state !== "streaming") stable.set(i, p);
        written.push(p);
      } else if (p.type === "step-start") {
        stable.set(i, p);
        written.push(p);
      } else {
        const call = checked(p, tools);
        // Arguments still on their way would show as a call that is not one yet.
        if (!call || call.state === "input-streaming") continue;
        stable.set(i, call);
        written.push(call);
      }
    }
    return written;
  };
}

export async function runAgent(req: AgentRequest): Promise<TurnState> {
  if (req.signal.aborted) return { status: "stopped" };
  const deadline = new AbortController();
  const signal = AbortSignal.any([req.signal, deadline.signal]);
  // A browser operation already in flight need not observe cancellation.
  const timer = setTimeout(() => deadline.abort(), DEADLINE_MS);
  let cancel: () => void = () => {};
  const cancelled = new Promise<TurnState>((resolve) => {
    cancel = () =>
      resolve(
        deadline.signal.aborted ? { status: "failed", kind: "steps" } : { status: "stopped" },
      );
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([cancelled, run({ ...req, signal })]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

type AgentInput = Omit<AgentRequest, "llm" | "tabs" | "signal" | "update" | "evidence">;

function projection({
  messages,
  outputLang,
  instructions,
  contextTokens,
  source,
  files,
  videoSummary,
  oneShot,
  recording,
}: AgentInput) {
  const system = withInstructions(
    agentSystem(outputLang) + (videoSummary ? VIDEO_CONTEXT_RULE : ""),
    instructions,
  );
  const view = (parts: ChatPart[]) =>
    contextFor(messages, parts, system, source, files, videoSummary);
  const budget = agentBudget(contextTokens);
  const firstBudget = oneShot ? budget - toolTokens(!!recording?.available) : budget;
  // Clearing changes the cached prefix. Do it only when it helps, before answering or on refusal.
  function trim(parts: ChatPart[], refused = false) {
    const size = view(parts).size;
    if (refused || size > (parts.some(isCall) ? firstBudget : (firstBudget * 2) / 3)) {
      const marked: ChatPart[] = [...parts, { type: "data-trimmed", data: null }];
      const smaller = view(marked).size;
      if (smaller < size) return { parts: marked, size: smaller };
    }
    return { parts, size };
  }
  return { system, view, trim, budget, firstBudget };
}

/** Preflight a fresh answer with exactly the same history trimming and output reserve. */
export function fitsAgent(input: AgentInput, evidence: string) {
  const { firstBudget, trim } = projection({ ...input, oneShot: true });
  return !!recordingEvidence(evidence, firstBudget - trim([]).size, true);
}

async function run(req: AgentRequest): Promise<TurnState> {
  const { messages, llm, tabs, signal, evidence, oneShot, videoSummary, recording, update } = req;
  const answer = messages.at(-1);
  if (answer?.role !== "assistant" || !("calls" in answer.metadata))
    throw new Error("Missing running answer");
  const { system, view, trim, budget, firstBudget } = projection(req);
  const runtime = agentTools({ tabs, messages, signal, recording });
  let calls = answer.metadata.calls;
  let parts = completedParts(isolateRecording(answer.parts), true);
  const waiting = () => parts.some((p) => isCall(p) && p.state === "approval-requested");
  if (waiting()) return { status: "waiting" };
  const failed = (
    kind: Extract<TurnState, { status: "failed" }>["kind"],
    call?: CallRecord,
  ): TurnState => ({ status: "failed", kind, ...(call?.error && { error: call.error }) });
  const stopped: TurnState = { status: "stopped" };
  /** Runs what the model asked for, and what a stopped run left open. */
  const settle = () =>
    runtime.settle(parts, async (next) => {
      if (signal.aborted) return;
      parts = runtime.annotate(next);
      await update(parts, calls, true);
    });
  await settle();
  if (signal.aborted) return stopped;
  if (waiting()) return { status: "waiting" };
  const first = trim(parts);
  if (first.parts !== parts) {
    parts = first.parts;
    await update(parts, calls, true);
  }
  if (first.size > firstBudget) return failed("full");
  let summary: { step: number; text?: string } | undefined;
  for (let step = 0; step < MAX_STEPS; ) {
    if (signal.aborted) return stopped;
    const context = view(parts);
    const once = oneShot && step === 0;
    const available = (once ? firstBudget : budget) - context.size;
    // Only live recording deltas may be repeated on a context retry.
    if (evidence && !oneShot && summary?.step !== step) summary = { step, text: evidence() };
    const data = recordingEvidence(once ? evidence?.() : summary?.text, available, once);
    if (once && !data) return failed("full");
    if (data) context.messages.push(data.message);
    runtime.setRoom(available - (data?.tokens ?? 0));
    const tools = runtime.tools();
    const read = stepReader(runtime.sources, tools);
    const base = parts;
    let written: ChatPart[] = [];
    let call: CallRecord | undefined;
    for await (const event of llm.step({
      oneShot: once,
      system,
      messages: context.messages,
      signal,
      tools,
      repairInput,
    })) {
      if (event.type === "end") {
        call = event.call;
        calls = [...calls, call];
        break;
      }
      if (signal.aborted) continue;
      const next = read(event.parts);
      // Hidden reasoning and signatures can depend on data we must not replay.
      written = uniqueIds(
        data || videoSummary ? stripProviderState(next) : next,
        base,
        calls.length,
      );
      await update(runtime.annotate([...base, ...written]), calls, false);
    }
    if (signal.aborted || call?.outcome === "cancelled") return stopped;
    if (!call) return failed("error");
    const overflow = call.error?.kind === "context-length";
    parts = runtime.annotate(overflow ? base : [...base, ...isolateRecording(written)]);
    await update(parts, calls, true);
    // Claude refuses thinking whose earlier messages or system prompt have changed since.
    const refused = call.error?.kind === "bad-request" && context.replayed;
    if (!once && (overflow || refused)) {
      const next = trim(parts, true);
      if (next.parts !== parts) {
        parts = next.parts;
        await update(parts, calls, true);
        continue;
      }
    }
    if (overflow) return failed("full", call);
    if (call.outcome === "failed") {
      const unsupported =
        calls.length === 1 &&
        call.error?.kind === "bad-request" &&
        /tool/i.test(call.error.message);
      return failed(unsupported ? "no-tools" : "error", call);
    }
    if (call.finish === "length" || call.finish === "content-filter") return failed("cut-off");
    if (!written.some(isCall)) {
      const text = written.some((p) => p.type === "text" && p.text.trim());
      return text && call.finish === "stop" ? { status: "done" } : failed("error");
    }
    await settle();
    if (signal.aborted) return stopped;
    if (waiting()) return { status: "waiting" };
    if (isStuck(parts)) return failed("stuck");
    step++;
  }
  return failed("steps");
}
