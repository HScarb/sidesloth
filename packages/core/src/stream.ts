// Runs one model call, either collecting its text (group summaries) or
// streaming it through the citation rewriter (the answer the reader sees).
import type { CallRecord, Llm, StreamRequest } from "@sidesloth/llm";
import type { createCitationRewriter } from "./citations";
import type { AnswerEvent } from "./types";

export async function collect(
  llm: Llm,
  req: StreamRequest,
): Promise<{ text: string; call: CallRecord }> {
  let text = "";
  for await (const event of llm.stream(req)) {
    if (event.type === "text") text += event.text;
    else if (event.type === "end") return { text, call: event.call };
  }
  throw new Error("model stream ended without a record");
}

export async function* answer(
  llm: Llm,
  req: StreamRequest,
  rewriter: ReturnType<typeof createCitationRewriter>,
  calls: CallRecord[],
): AsyncGenerator<AnswerEvent, CallRecord> {
  for await (const event of llm.stream(req)) {
    if (event.type === "reasoning") {
      yield event;
      continue;
    }
    if (event.type === "text") {
      const text = rewriter.push(event.text);
      if (text) yield { type: "text", text };
      continue;
    }
    calls.push(event.call);
    const rest = event.call.outcome === "cancelled" ? "" : rewriter.flush();
    if (rest) yield { type: "text", text: rest };
    return event.call;
  }
  throw new Error("model stream ended without a record");
}

export function endFrom(
  call: CallRecord,
  calls: readonly CallRecord[],
  invalidCitations: number,
): Extract<AnswerEvent, { type: "end" }> {
  return {
    type: "end",
    outcome: call.outcome,
    error: call.error,
    finish: call.finish,
    calls,
    invalidCitations,
  };
}
