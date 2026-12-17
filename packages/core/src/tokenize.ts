// MiniSearch's default tokenizer splits on spaces and punctuation, so a whole
// Chinese sentence would be one term. Latin text splits into lowercase words;
// CJK runs become single characters plus bigrams, so one-character queries hit.
const CJK_RUN = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]+/gu;
const WORD = /[\p{L}\p{N}]+/gu;

export function tokenize(text: string): string[] {
  const terms: string[] = [];
  const latin = text.replace(CJK_RUN, (run) => {
    const chars = Array.from(run);
    for (let i = 0; i < chars.length; i++) {
      terms.push(chars[i] as string);
      if (i + 1 < chars.length) terms.push(`${chars[i]}${chars[i + 1]}`);
    }
    return " ";
  });
  for (const word of latin.match(WORD) ?? []) terms.push(word.toLowerCase());
  return terms;
}
