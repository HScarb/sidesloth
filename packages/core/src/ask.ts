// Answers a question over one or more snapshots. When everything fits the
// budget the pages go first in the conversation, unchanged between follow-ups,
// so the provider can reuse the cached prefix; otherwise BM25 picks passages,
// searching with the previous question too so "and the second one?" works.
import type { CallRecord, ChatMessage, Llm } from "@sidesloth/llm";
import type { PageDoc } from "@sidesloth/perception";
import { budgetFor, estimateTokens, OUTPUT_TOKENS, room } from "./budget";
import type { Attachment, Excerpt } from "./chat";
import { createCitationRewriter, type Numbered, numberChunks, toCitation } from "./citations";
import { type Files, withFiles } from "./files";
import {
  askSystem,
  generalSystem,
  recordingEvidence,
  renderPassages,
  VIDEO_CONTEXT_RULE,
  videoQuestion,
  withExcerpts,
  withInstructions,
} from "./prompts";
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
    const cost =
      estimateTokens(withExcerpts(turn.question, turn.excerpts)) + estimateTokens(turn.answer);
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

/**
 * The question's passages, taking turns with the best one for each excerpt from this page and
 * its neighbours. Searching for both in one query buries the question's own matches.
 */
async function search(page: Numbered[], query: string, excerpts: readonly Excerpt[]) {
  const index = await buildIndex(page);
  const own = excerpts.filter(({ url }) => withoutHash(url) === withoutHash(page[0]?.doc.url));
  const found = rotate([
    retrieve(index, page, query),
    ...own.map(({ text }) => retrieve(index, page, text, 1)),
  ]);
  return [...new Set(found)];
}

const withoutHash = (url = "") => url.split("#", 1)[0];

function conversation(pages: string, turns: readonly Turn[], files: Files): ChatMessage[] {
  return turns.flatMap((turn, i) => {
    const question = withExcerpts(turn.question, turn.excerpts);
    const before = i === 0 && pages ? `${pages}\n\n` : "";
    const user = withFiles(before, turn.attachments ?? [], files, question);
    return i === turns.length - 1
      ? [{ role: "user" as const, content: user }]
      : [
          { role: "user" as const, content: user },
          { role: "assistant" as const, content: turn.answer },
        ];
  });
}

export async function* ask(
  input: {
    question: string;
    /** Authorized recording summary, not part of the question or its history. */
    evidence?: string;
    videoSummary?: string;
    excerpts?: readonly Excerpt[];
    docs: readonly PageDoc[];
    history: readonly Turn[];
    attachments?: readonly Attachment[];
    /** What is in the attachments, of the history as well. */
    files?: Files;
  },
  llm: Llm,
  opts: FlowOptions,
): AsyncGenerator<AnswerEvent> {
  const budget = budgetFor(opts.contextTokens);
  const history = keepHistory(input.history, budget);
  const { excerpts, attachments, videoSummary } = input;
  const question = videoQuestion(input.question, videoSummary);
  const turns = [...history, { question, excerpts, attachments, answer: "" }];
  const system = withInstructions(
    (input.docs.length ? askSystem : generalSystem)(opts.outputLang) +
      (videoSummary ? VIDEO_CONTEXT_RULE : ""),
    opts.instructions,
  );
  const fixed = [system, ...turns.flatMap((t) => [withExcerpts(t.question, t.excerpts), t.answer])];
  const available = room(fixed, OUTPUT_TOKENS, budget);
  if (videoSummary && available < 0) {
    yield { type: "sources", sources: [] };
    yield {
      type: "end",
      outcome: "failed",
      finish: null,
      calls: [],
      invalidCitations: 0,
      error: { kind: "context-length", status: null, retryAfterMs: null, message: "" },
    };
    return;
  }
  const evidence = recordingEvidence(input.evidence, available);
  const limit = available - (evidence?.tokens ?? 0);
  const all = numberChunks(input.docs);
  let chosen = all;
  if (estimateTokens(renderPassages(all)) > limit) {
    const previous = history.at(-1);
    const query = `${previous?.question ?? ""} ${input.question}`;
    const excerpts = [...(input.excerpts ?? []), ...(previous?.excerpts ?? [])];
    let offset = 0;
    const ranked = await Promise.all(
      input.docs.map(async (doc) => {
        const page = all.slice(offset, offset + doc.chunks.length);
        offset += doc.chunks.length;
        const found = await search(page, query, excerpts);
        return found.length ? found : page;
      }),
    );
    // Fit in rank order so the best matches survive the budget, then restore page order.
    chosen = fitPassages(rotate(ranked), limit).sort((a, b) => a.label - b.label);
  }
  yield { type: "sources", sources: chosen.map(toCitation) };
  const rewriter = createCitationRewriter(new Set(chosen.map((p) => p.label)));
  const calls: CallRecord[] = [];
  const messages = conversation(renderPassages(chosen), turns, input.files ?? new Map());
  if (evidence) messages.splice(-1, 0, evidence.message);
  const call = yield* answer(
    llm,
    {
      reasoning: true,
      system,
      messages,
      maxOutputTokens: OUTPUT_TOKENS,
      signal: opts.signal,
    },
    rewriter,
    calls,
  );
  yield endFrom(call, calls, rewriter.invalid());
}
