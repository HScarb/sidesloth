// Token estimates and the context budget. CJK characters count as one token
// each, everything else as one token per four characters: a conservative,
// model-independent rule that never needs a tokenizer.
export const CONTEXT_TOKENS = 24_000;
export const OUTPUT_TOKENS = 1_500;

const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/gu;

export function estimateTokens(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  return cjk + Math.ceil((text.length - cjk) / 4);
}

/** Tokens left for page content in one request after the fixed parts and the answer. */
export function room(fixed: readonly string[], output = OUTPUT_TOKENS): number {
  return CONTEXT_TOKENS - output - fixed.reduce((sum, part) => sum + estimateTokens(part), 0);
}
