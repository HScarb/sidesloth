// Answers a question over one or more snapshots. When everything fits the
// budget the pages go first in the conversation, unchanged between follow-ups,
// so the provider can reuse the cached prefix; otherwise BM25 picks passages,
// searching with the previous question too so "and the second one?" works.
import type { CallRecord, ChatMessage, Llm } from "@sidesloth/llm";
import type { PageDoc } from "@sidesloth/perception";
import { budgetFor, estimateTokens, OUTPUT_TOKENS, room } from "./budget";
import { createCitationRewriter, type Numbered, numberChunks, toCitation } from "./citations";
import { askSystem, generalSystem, renderPassages, withInstructions } from "./prompts";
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

function fitPassages(passages: Iterable<Numbered>, limit: number): Numbered[] {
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

function* rotate(pages: Numbered[][]) {
  const rounds = Math.max(...pages.map((page) => page.length));
  for (let rank = 0; rank < rounds; rank++) {
    for (const page of pages) {
      const passage = page[rank];
      if (passage) yield passage;
    }
  }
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
  const system = withInstructions(
    (input.docs.length ? askSystem : generalSystem)(opts.outputLang),
    opts.instructions,
  );
  const budget = budgetFor(opts.contextTokens);
  const history = keepHistory(input.history, budget);
  const fixed = [system, input.question, ...history.flatMap((t) => [t.question, t.answer])];
  const limit = room(fixed, OUTPUT_TOKENS, budget);
  const all = numberChunks(input.docs);
  let chosen = all;
  if (estimateTokens(renderPassages(all)) > limit) {
    const previous = history.at(-1)?.question ?? "";
    let offset = 0;
    const ranked = await Promise.all(
      input.docs.map(async (doc) => {
        const page = all.slice(offset, offset + doc.chunks.length);
        offset += doc.chunks.length;
        const found = retrieve(await buildIndex(page), page, `${previous} ${input.question}`);
        return found.length ? found : page;
      }),
    );
    // Fit in rank order so the best matches survive the budget, then restore page order.
    chosen = fitPassages(rotate(ranked), limit).sort((a, b) => a.label - b.label);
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
