// Answers a question over one or more snapshots. When everything fits the
// budget the pages go first in the conversation, unchanged between follow-ups,
// so the provider can reuse the cached prefix; otherwise BM25 picks passages,
// searching with the previous question too so "and the second one?" works.
import type { CallRecord, ChatMessage, Llm } from "@sidesloth/llm";
import type { PageDoc } from "@sidesloth/perception";
import { budgetFor, estimateTokens, OUTPUT_TOKENS, room } from "./budget";
import { createCitationRewriter, type Numbered, numberChunks, toCitation } from "./citations";
import { askSystem, generalSystem, renderPassages } from "./prompts";
import { buildIndex, retrieve } from "./retrieval";
import { answer, endFrom } from "./stream";
import type { AnswerEvent, FlowOptions, Turn } from "./types";

/** History never takes more than this share of the budget; older turns go first. */
const HISTORY_SHARE = 1 / 3;

function keepHistory(history: readonly Turn[], budget: number): Turn[] {
  const kept: Turn[] = [];
  let tokens = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const turn = history[i] as Turn;
    const cost = estimateTokens(turn.question) + estimateTokens(turn.answer);
    if (tokens + cost > budget * HISTORY_SHARE) break;
    kept.unshift(turn);
    tokens += cost;
  }
  return kept;
}

function fitPassages(passages: readonly Numbered[], limit: number): Numbered[] {
  const out: Numbered[] = [];
  let tokens = 0;
  for (const passage of passages) {
    const cost = estimateTokens(renderPassages([passage]));
    if (tokens + cost > limit) break;
    out.push(passage);
    tokens += cost;
  }
  return out;
}

function conversation(pages: string, history: readonly Turn[], question: string): ChatMessage[] {
  const turns = [...history, { question, answer: "" }];
  return turns.flatMap((turn, i) => {
    const user = i === 0 && pages ? `${pages}\n\n${turn.question}` : turn.question;
    return i === turns.length - 1
      ? [{ role: "user" as const, content: user }]
      : [
          { role: "user" as const, content: user },
          { role: "assistant" as const, content: turn.answer },
        ];
  });
}

export async function* ask(
  input: { question: string; docs: readonly PageDoc[]; history: readonly Turn[] },
  llm: Llm,
  opts: FlowOptions,
): AsyncGenerator<AnswerEvent> {
  const system = input.docs.length ? askSystem(opts.outputLang) : generalSystem(opts.outputLang);
  const budget = budgetFor(opts.contextTokens);
  const history = keepHistory(input.history, budget);
  const fixed = [system, input.question, ...history.flatMap((t) => [t.question, t.answer])];
  const limit = room(fixed, OUTPUT_TOKENS, budget);
  const all = numberChunks(input.docs);
  let chosen = all;
  if (estimateTokens(renderPassages(all)) > limit) {
    const index = await buildIndex(all);
    const previous = history.at(-1)?.question ?? "";
    const found = retrieve(index, all, `${previous} ${input.question}`);
    // Fit in rank order so the best matches survive the budget, then restore page order.
    chosen = fitPassages(found.length ? found : all, limit).sort((a, b) => a.label - b.label);
  }
  yield { type: "sources", sources: chosen.map(toCitation) };
  const rewriter = createCitationRewriter(new Set(chosen.map((p) => p.label)));
  const calls: CallRecord[] = [];
  const call = yield* answer(
    llm,
    {
      reasoning: true,
      system,
      messages: conversation(renderPassages(chosen), history, input.question),
      maxOutputTokens: OUTPUT_TOKENS,
      signal: opts.signal,
    },
    rewriter,
    calls,
  );
  yield endFrom(call, calls, rewriter.invalid());
}
