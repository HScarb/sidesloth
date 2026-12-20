// A scripted Llm for tests of code that calls models (core, the side panel).
// Each stream() takes the next turn from the script, records what it was
// asked, and honors the abort signal between chunks.
import type { CallRecord, Llm, LlmErrorKind, LlmEvent, StreamRequest, Tier, Usage } from "./types";

export type FakeTurn = {
  text?: readonly string[];
  /** Fail after the text with this kind. */
  error?: LlmErrorKind;
  usage?: Partial<Usage>;
  finish?: "stop" | "length";
  /** Awaited before each chunk, so a test can hold a stream open and abort it. */
  gate?: () => Promise<void>;
};

export type RecordedCall = {
  tier: Tier;
  system: string;
  messages: StreamRequest["messages"];
  maxOutputTokens: number | undefined;
  signal: AbortSignal;
};

export function createFakeLlm(
  script: readonly FakeTurn[] | ((req: StreamRequest, index: number) => FakeTurn),
  models: { main: string; cheap?: string } = { main: "fake-main" },
): Llm & { calls: readonly RecordedCall[] } {
  const calls: RecordedCall[] = [];
  return {
    calls,
    step() {
      throw new Error("Unexpected Agent step in a text-only script");
    },
    async *stream(req): AsyncIterable<LlmEvent> {
      const index = calls.length;
      calls.push({
        tier: req.tier,
        system: req.system,
        messages: req.messages.map((m) => ({ ...m })),
        maxOutputTokens: req.maxOutputTokens,
        signal: req.signal,
      });
      const turn = typeof script === "function" ? script(req, index) : (script[index] ?? {});
      const started = performance.now();
      let first: number | null = null;
      let cancelled = req.signal.aborted;
      for (const text of turn.text ?? []) {
        if (cancelled) break;
        await turn.gate?.();
        if (req.signal.aborted) {
          cancelled = true;
          break;
        }
        first ??= performance.now() - started;
        yield { type: "text", text };
      }
      cancelled ||= req.signal.aborted;
      const usage: Usage = {
        inputTokens: turn.usage?.inputTokens ?? null,
        outputTokens: turn.usage?.outputTokens ?? null,
        cachedInputTokens: turn.usage?.cachedInputTokens ?? null,
      };
      const failed = cancelled ? undefined : turn.error;
      const call: CallRecord = {
        model: req.tier === "cheap" && models.cheap ? models.cheap : models.main,
        tier: req.tier,
        outcome: cancelled ? "cancelled" : failed ? "failed" : "success",
        finish: cancelled || failed ? null : (turn.finish ?? "stop"),
        usage,
        firstTokenMs: first,
        totalMs: performance.now() - started,
        error: failed
          ? { kind: failed, status: null, retryAfterMs: null, message: `fake ${failed}` }
          : null,
      };
      yield { type: "end", call };
    },
  };
}
