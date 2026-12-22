// Token estimates and the context budget. CJK characters count as one token
// each, everything else as one token per four characters: a conservative,
// model-independent rule that never needs a tokenizer.
export const CONTEXT_TOKENS = 24_000;
export const OUTPUT_TOKENS = 1_500;
/** A video summary has two parts; small context windows get a quarter of their budget. */
export const VIDEO_OUTPUT_TOKENS = 3_000;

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
export function budgetFor(contextWindow: number | undefined, base = CONTEXT_TOKENS): number {
  return contextWindow ? Math.min(base, Math.floor(contextWindow / 2)) : base;
}

/** Tokens left for page content in one request after the fixed parts and the answer. */
export function room(fixed: readonly string[], output = OUTPUT_TOKENS, budget = CONTEXT_TOKENS) {
  return budget - output - fixed.reduce((sum, part) => sum + estimateTokens(part), 0);
}
