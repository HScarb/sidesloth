// Token estimates and the context budget. CJK characters count as one token
// each, everything else as one token per four characters: a conservative,
// model-independent rule that never needs a tokenizer.
export const CONTEXT_TOKENS = 24_000;
export const OUTPUT_TOKENS = 1_500;
/** A video summary has two parts; small context windows get a quarter of their budget. */
export const VIDEO_OUTPUT_TOKENS = 3_000;

/** For one message, and again for all a follow-up sends with it. */
export const MAX_FILES = 5;
/** Images and PDFs. The provider must answer within 25 s, the upload included (llm's request.ts). */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Text files, on top of the budget for pages. */
export const MAX_FILE_TOKENS = CONTEXT_TOKENS;
/** About what providers count for an image of 1568 px; a PDF's pages are not known here. */
export const MEDIA_TOKENS = 1_600;

const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/gu;

export function estimateTokens(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  return cjk + Math.ceil((text.length - cjk) / 4);
}

/** The start of the text that comes to at most this many tokens. */
export function cutToTokens(text: string, limit: number): string {
  let cut = text;
  for (let size = estimateTokens(cut); size > limit; size = estimateTokens(cut))
    cut = cut.slice(0, Math.floor((cut.length * Math.max(0, limit)) / size));
  return cut;
}

/**
 * The budget for one request: never above the default, and at most half of
 * the model's context window when it is known. A large window never raises it,
 * so cost and speed stay as they are.
 */
export function budgetFor(contextWindow: number | undefined): number {
  return contextWindow ? Math.min(CONTEXT_TOKENS, Math.floor(contextWindow / 2)) : CONTEXT_TOKENS;
}

/** Most current models take at least this much; one that takes less says so, and Agent makes room. */
const USUAL_WINDOW = 128_000;

/** What an Agent request may come to: the model's context, less a fifth for its answer and for estimates that are off. */
export const agentBudget = (contextWindow = USUAL_WINDOW) => Math.floor(contextWindow * 0.8);

/** Tokens left for page content in one request after the fixed parts and the answer. */
export function room(fixed: readonly string[], output = OUTPUT_TOKENS, budget = CONTEXT_TOKENS) {
  return budget - output - fixed.reduce((sum, part) => sum + estimateTokens(part), 0);
}
