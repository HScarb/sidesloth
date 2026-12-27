// Summarizes one snapshot. A page that fits the budget goes to the model in
// one call; a longer one is packed by section into groups that the same model
// summarizes two at a time without reasoning, then merges them. Citation
// numbers are assigned once per run, so they never collide across groups.
import type { CallRecord, Llm } from "@sidesloth/llm";
import type { PageDoc } from "@sidesloth/perception";
import { budgetFor, estimateTokens, OUTPUT_TOKENS, room, VIDEO_OUTPUT_TOKENS } from "./budget";
import { createCitationRewriter, type Numbered, numberChunks, toCitation } from "./citations";
import {
  askSystem,
  groupSystem,
  mergeSystem,
  renderParts,
  renderPassages,
  summaryPrompt,
  summaryRequest,
  videoGroupSystem,
  videoMergeSystem,
  videoSystem,
  withInstructions,
} from "./prompts";
import { answer, collect, endFrom } from "./stream";
import type { AnswerEvent, FlowOptions } from "./types";

export const GROUP_OUTPUT_TOKENS = 600;
const CONCURRENCY = 2;

/** Packs passages in order, starting a new group at a top-level section when the current one is half full. */
export function packGroups(passages: readonly Numbered[], limit: number): Numbered[][] {
  const groups: Numbered[][] = [];
  let current: Numbered[] = [];
  let size = 0;
  let section: string | undefined;
  for (const passage of passages) {
    const tokens = estimateTokens(renderPassages([passage]));
    const top = passage.chunk.headings[0];
    const newSection = top !== section && size > limit / 2;
    if (current.length && (size + tokens > limit || newSection)) {
      groups.push(current);
      current = [];
      size = 0;
    }
    current.push(passage);
    size += tokens;
    section = top;
  }
  if (current.length) groups.push(current);
  return groups;
}

type GroupResult = { index: number; text: string; call: CallRecord };

export async function* summarize(
  doc: PageDoc,
  llm: Llm,
  opts: FlowOptions,
  videoContext?: string,
): AsyncGenerator<AnswerEvent> {
  const passages = numberChunks([doc]);
  yield { type: "sources", sources: passages.map(toCitation) };
  const rewriter = createCitationRewriter(new Set(passages.map((p) => p.label)));
  const calls: CallRecord[] = [];
  const lang = opts.outputLang.tag;
  // A video's passages carry times. Its summary has two parts, so it is longer,
  // and is shown while it plays, so it starts without reasoning.
  const isVideo = !!doc.chunks[0]?.time;
  const prompts = isVideo
    ? { whole: videoSystem(lang), group: videoGroupSystem, merge: videoMergeSystem }
    : { whole: askSystem(opts.outputLang), group: groupSystem, merge: mergeSystem };
  const pages = renderPassages(passages);
  const whole = isVideo ? pages : `${pages}\n\n${summaryRequest(lang)}`;
  // The two parts of a video summary are split by their format, so nothing is added there.
  const instructions = isVideo ? "" : opts.instructions;
  const system = withInstructions(prompts.whole, instructions);
  const budget = budgetFor(opts.contextTokens);
  const output = isVideo ? Math.min(VIDEO_OUTPUT_TOKENS, Math.floor(budget / 4)) : OUTPUT_TOKENS;

  const context = isVideo ? videoContext : undefined;
  const spare = room([system, whole], output, budget);
  if (spare >= 0) {
    const call = yield* answer(
      llm,
      {
        reasoning: !isVideo,
        ...summaryPrompt(system, whole, context, spare),
        maxOutputTokens: output,
        signal: opts.signal,
      },
      rewriter,
      calls,
    );
    yield endFrom(call, calls, rewriter.invalid());
    return;
  }

  const groups = packGroups(passages, room([prompts.group(lang)], GROUP_OUTPUT_TOKENS, budget));
  const controller = new AbortController();
  const stop = () => controller.abort();
  opts.signal.addEventListener("abort", stop, { once: true });
  try {
    yield { type: "progress", done: 0, total: groups.length };
    const parts: string[] = new Array(groups.length);
    const running = new Map<number, Promise<GroupResult>>();
    let next = 0;
    let done = 0;
    const start = (index: number) => {
      const group = groups[index] ?? [];
      running.set(
        index,
        collect(llm, {
          system: prompts.group(lang),
          messages: [{ role: "user", content: renderPassages(group) }],
          maxOutputTokens: GROUP_OUTPUT_TOKENS,
          signal: controller.signal,
        }).then(({ text, call }) => ({ index, text, call })),
      );
    };
    while (done < groups.length) {
      while (running.size < CONCURRENCY && next < groups.length) start(next++);
      const result = await Promise.race(running.values());
      running.delete(result.index);
      calls.push(result.call);
      if (result.call.outcome !== "success") {
        // One failed or cancelled group ends the run; the others are aborted
        // and their records kept.
        controller.abort();
        for (const other of await Promise.all(running.values())) calls.push(other.call);
        yield endFrom(result.call, calls, 0);
        return;
      }
      parts[result.index] = result.text;
      done++;
      yield { type: "progress", done, total: groups.length };
    }
    const merge = withInstructions(prompts.merge(lang), instructions);
    const content = renderParts(parts);
    const remaining = context ? room([merge, content], output, budget) : 0;
    const call = yield* answer(
      llm,
      {
        reasoning: !isVideo,
        ...summaryPrompt(merge, content, context, remaining),
        maxOutputTokens: output,
        signal: controller.signal,
      },
      rewriter,
      calls,
    );
    yield endFrom(call, calls, rewriter.invalid());
  } finally {
    opts.signal.removeEventListener("abort", stop);
  }
}
