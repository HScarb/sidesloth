import type { CallRecord, Llm } from "@sidesloth/llm";
import type { UIMessage } from "ai";
import { agentTools, validCall } from "./agent-tools";
import type { AgentTabs, ChatMessage, ChatPart, Source, StateSource, TurnState } from "./chat";
import { createCitationRewriter } from "./citations";
import { answered, completedParts, contextFor, isCall } from "./projection";
import { agentSystem, withInstructions } from "./prompts";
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
  /** The model's context window when known: it only lowers the budget. */
  contextTokens?: number;
  /** The model this run calls; its own reasoning and provider state go back to it. */
  source?: StateSource;
  update(parts: ChatPart[], calls: CallRecord[], checkpoint: boolean): Promise<void>;
};

// SDK snapshots repeat the entire text. Rewrite only its new suffix.
function stepReader(sources: Source[]) {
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
      } else if (
        p.type === "step-start" ||
        ((p.type === "tool-list_tabs" || p.type === "tool-read_tab") && validCall(p))
      ) {
        if (p.type === "step-start" || answered(p)) stable.set(i, p);
        written.push(p);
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

async function run({
  messages,
  llm,
  tabs,
  signal,
  outputLang,
  instructions,
  contextTokens,
  source,
  update,
}: AgentRequest): Promise<TurnState> {
  const answer = messages.at(-1);
  if (answer?.role !== "assistant" || !("calls" in answer.metadata))
    throw new Error("Missing running answer");
  const system = withInstructions(agentSystem(outputLang), instructions);
  const refs =
    messages.at(-2)?.parts.flatMap((part) => (part.type === "data-page" ? [part.data] : [])) ?? [];
  const runtime = agentTools(tabs, answer.parts, signal, refs);
  let calls = answer.metadata.calls;
  let parts = completedParts(answer.parts, true);
  const waiting = () => parts.some((p) => isCall(p) && p.state === "approval-requested");
  if (waiting()) return { status: "waiting" };
  let retry = false;
  const failed = (
    kind: Extract<TurnState, { status: "failed" }>["kind"],
    call?: CallRecord,
  ): TurnState => ({ status: "failed", kind, ...(call?.error && { error: call.error }) });
  const stopped: TurnState = { status: "stopped" };
  parts = runtime.annotate(await runtime.recover(parts));
  if (signal.aborted) return stopped;
  if (waiting()) {
    await update(parts, calls, true);
    return { status: "waiting" };
  }
  for (let step = 0; step < MAX_STEPS; ) {
    if (signal.aborted) return stopped;
    const context = contextFor(messages, parts, system, retry, { contextTokens, source });
    if (!context) return failed("full");
    if (context.trimmed && !parts.some((part) => part.type === "data-trimmed")) {
      parts = [...parts, { type: "data-trimmed", data: null }];
      await update(parts, calls, false);
    }
    const initialParts = parts.filter(isCall).filter((p) => p.state === "approval-responded");
    const read = stepReader(runtime.sources);
    let base = parts;
    let written: ChatPart[] = [];
    let results = 0;
    let call: CallRecord | undefined;
    for await (const event of llm.step({
      system,
      messages: context.messages,
      signal,
      initialParts,
      tools: runtime.tools,
      toolApproval: runtime.policy(initialParts),
    })) {
      if (event.type === "end") {
        call = event.call;
        calls = [...calls, call];
        break;
      }
      if (signal.aborted) continue;
      const snapshot = read(event.parts);
      // The SDK settles previously approved tools before opening this model step.
      if (initialParts.length) {
        const prefix = snapshot.slice(0, initialParts.length).filter(isCall);
        base = parts.map((p) =>
          isCall(p) && p.state === "approval-responded"
            ? (prefix.find((r) => r.toolCallId === p.toolCallId) ?? p)
            : p,
        );
      }
      written = snapshot.slice(initialParts.length);
      const count = snapshot.filter(answered).length;
      await update(runtime.annotate([...base, ...written]), calls, count > results);
      results = count;
    }
    if (signal.aborted || call?.outcome === "cancelled") return stopped;
    if (!call) return failed("error");
    const overflow = call.error?.kind === "context-length";
    parts = runtime.annotate(overflow ? base : [...base, ...written]);
    await update(parts, calls, true);
    if (overflow) {
      if (retry) return failed("full", call);
      retry = true;
      continue;
    }
    if (call.outcome === "failed") {
      const unsupported =
        calls.length === 1 &&
        call.error?.kind === "bad-request" &&
        /tool/i.test(call.error.message);
      return failed(unsupported ? "no-tools" : "error", call);
    }
    if (call.finish === "length" || call.finish === "content-filter") return failed("cut-off");
    if (waiting()) return { status: "waiting" };
    if (!written.some(isCall)) {
      const text = written.some((p) => p.type === "text" && p.text.trim());
      return text && call.finish === "stop" ? { status: "done" } : failed("error");
    }
    if (written.some((p) => isCall(p) && !answered(p))) return failed("error");
    retry = false;
    step++;
  }
  return failed("steps");
}
