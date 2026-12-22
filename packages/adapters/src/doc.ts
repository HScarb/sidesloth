// Packs caption cues into passages of about 45 seconds, so a citation lands
// close to where something is said. The result is an ordinary PageDoc whose
// chunks carry the time they cover.
import type { Chunk, PageDoc } from "@sidesloth/perception";
import { fnv1a64 } from "@sidesloth/perception/hash";
import type { Captions } from "./types";

const TARGET_SECONDS = 45;
const TARGET_CHARS = 1200;
const MAX_CHARS = 200_000;

export function toVideoDoc(
  { title, lang, cues }: Omit<Captions, "isPrivate">,
  url: string,
): PageDoc {
  const chunks: Chunk[] = [];
  let chars = 0;
  let truncated = false;
  let texts: string[] = [];
  let start = 0;
  let end = 0;
  let size = 0;

  const close = () => {
    if (!texts.length) return;
    const text = texts.join(" ");
    if (chars + text.length > MAX_CHARS) truncated = true;
    else {
      chars += text.length;
      const anchor = { start: text.slice(0, 80), end: text.slice(-80) };
      chunks.push({
        id: `c${chunks.length + 1}`,
        headings: [],
        text,
        anchor,
        time: { start, end },
      });
    }
    texts = [];
    size = 0;
  };

  for (const cue of cues) {
    if (texts.length && (cue.end - start > TARGET_SECONDS || size + cue.text.length > TARGET_CHARS))
      close();
    if (truncated) break;
    if (!texts.length) start = cue.start;
    end = Math.max(cue.end, cue.start);
    texts.push(cue.text);
    size += cue.text.length + 1;
  }
  if (!truncated) close();
  return {
    snapshotId: fnv1a64([url, ...chunks.map((chunk) => chunk.text)]),
    url,
    title,
    lang,
    byline: null,
    published: null,
    chunks,
    chars,
    scope: "full",
    truncated,
  };
}
