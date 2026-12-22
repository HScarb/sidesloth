import { type RecordedCall, textOf } from "@sidesloth/llm/testing";
import type { Chunk, PageDoc } from "@sidesloth/perception";
import { expect } from "vitest";
import { estimateTokens } from "../src/budget";
import type { AnswerEvent } from "../src/types";

export type Section = { heading: string; paragraphs: string[] };

export function makeDoc(sections: Section[], url = "https://page.test/a"): PageDoc {
  const chunks: Chunk[] = [];
  for (const section of sections) {
    for (const [i, paragraph] of section.paragraphs.entries()) {
      const text = i === 0 ? `## ${section.heading}\n\n${paragraph}` : paragraph;
      chunks.push({
        id: `c${chunks.length + 1}`,
        headings: [section.heading],
        text,
        anchor: { start: paragraph.slice(0, 20), end: paragraph.slice(-20) },
      });
    }
  }
  return {
    snapshotId: `snap-${url}`,
    url,
    title: "Test page",
    lang: "en",
    byline: null,
    published: null,
    chunks,
    chars: chunks.reduce((n, c) => n + c.text.length, 0),
    scope: "full",
    truncated: false,
  };
}

export const shortDoc = makeDoc([
  { heading: "Intro", paragraphs: ["Fetch replaces XMLHttpRequest for network calls."] },
  { heading: "Usage", paragraphs: ["Call fetch with a URL and await the response."] },
]);

/** About 60k tokens of English in 12 sections, so a summary must be grouped. */
export const longDoc = makeDoc(
  Array.from({ length: 12 }, (_, s) => ({
    heading: `Chapter ${s + 1}`,
    paragraphs: Array.from(
      { length: 4 },
      (_, p) =>
        `Chapter ${s + 1} part ${p + 1}. ${"Words about this chapter go here. ".repeat(140)}`,
    ),
  })),
);

export async function drain(events: AsyncIterable<AnswerEvent>) {
  const all: AnswerEvent[] = [];
  for await (const event of events) all.push(event);
  const end = all.at(-1);
  if (end?.type !== "end") throw new Error("flow did not end with an end event");
  return {
    all,
    end,
    text: all.flatMap((e) => (e.type === "text" ? [e.text] : [])).join(""),
    sources: all[0]?.type === "sources" ? all[0].sources : [],
  };
}

type Sent = { messages: readonly unknown[]; system?: unknown; tools?: unknown };

/**
 * Each request repeats the one before it and adds messages only at its end.
 * That is what a provider's prompt cache needs to serve what was already sent.
 */
export function expectOnlyAppends(requests: readonly Sent[]) {
  for (const [index, next] of requests.slice(1).entries()) {
    const before = requests[index] as Sent;
    expect([next.system, next.tools]).toEqual([before.system, before.tools]);
    expect(next.messages.length).toBeGreaterThan(before.messages.length);
    expect(next.messages.slice(0, before.messages.length)).toEqual(before.messages);
  }
}

export const opts = (signal = new AbortController().signal) => ({
  signal,
  outputLang: { tag: "zh-CN", followQuestion: false },
});

export function requestTokens(call: RecordedCall) {
  return (
    estimateTokens(call.system) +
    call.messages.reduce((n, m) => n + estimateTokens(textOf(m.content)), 0) +
    (call.maxOutputTokens ?? 0)
  );
}

export const zhDoc = makeDoc(
  [
    {
      heading: "馆舍",
      paragraphs: [`施工发现屋顶木梁有白蚁蛀蚀。${"馆舍翻新的细节。".repeat(1500)}`],
    },
    {
      heading: "数字化",
      paragraphs: [`扫描室完成了老照片数字化。${"数字化的细节。".repeat(1500)}`],
    },
    { heading: "经费", paragraphs: [`项目总预算六百八十万元。${"经费的细节。".repeat(1500)}`] },
    {
      heading: "读者",
      paragraphs: [`银发数字课堂累计两千三百人次。${"读者的细节。".repeat(1500)}`],
    },
  ],
  "https://page.test/zh",
);
