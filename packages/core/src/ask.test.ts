import { createFakeLlm } from "@sidesloth/llm/testing";
import { describe, expect, test } from "vitest";
import { drain, longDoc, makeDoc, opts, requestTokens, shortDoc, zhDoc } from "../test/docs";
import { CONTEXT_TOKENS } from "./budget";
import { ask } from "./index";

describe("ask", () => {
  test.each(["chapter", "compare"])(
    "rotates pages before spending the budget on %s",
    async (question) => {
      const other = { ...shortDoc, url: "https://page.test/b", snapshotId: "second" };
      const llm = createFakeLlm([{ text: ["ok"] }]);
      const result = await drain(
        ask({ question, docs: [longDoc, other], history: [] }, llm, {
          ...opts(),
          contextTokens: 6800,
        }),
      );
      expect(result.sources.map((source) => source.url)).toEqual([longDoc.url, other.url]);
    },
  );

  test("without a page, use general knowledge and history, not an empty page or citations", async () => {
    const llm = createFakeLlm([{ text: ["The sum is 4."] }]);
    const result = await drain(
      ask(
        {
          question: "And twice that?",
          docs: [],
          history: [{ question: "One plus one?", answer: "2" }],
        },
        llm,
        opts(),
      ),
    );
    expect(llm.calls[0]?.system).toMatch(/your own knowledge/i);
    expect(llm.calls[0]?.reasoning).toBe(true);
    expect(llm.calls[0]?.system).not.toContain("<page>");
    expect(llm.calls[0]?.messages.map((m) => m.content)).toEqual([
      "One plus one?",
      "2",
      "And twice that?",
    ]);
    expect(result.sources).toEqual([]);
    expect(result.text).toBe("The sum is 4.");
  });

  test("a short page goes first and stays the same across follow-ups, so the prefix can be cached", async () => {
    const llm = createFakeLlm([{ text: ["One [1]."] }, { text: ["Two [2]."] }]);
    await drain(
      ask({ question: "What replaces XHR?", docs: [shortDoc], history: [] }, llm, opts()),
    );
    const second = await drain(
      ask(
        {
          question: "And how to call it?",
          docs: [shortDoc],
          history: [{ question: "What replaces XHR?", answer: "One [1]." }],
        },
        llm,
        opts(),
      ),
    );
    const [first, next] = llm.calls;
    expect(next?.messages[0]).toEqual(first?.messages[0]);
    expect(next?.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(next?.messages[2]?.content).toBe("And how to call it?");
    expect(second.text).toBe("Two [2](cite:2).");
  });

  test("several pages can be asked at once, with numbers unique across them", async () => {
    const other = makeDoc(
      [{ heading: "Other", paragraphs: ["Another page."] }],
      "https://page.test/b",
    );
    const llm = createFakeLlm([{ text: ["Both [1] [3]."] }]);
    const { sources, text } = await drain(
      ask({ question: "Compare", docs: [shortDoc, other], history: [] }, llm, opts()),
    );
    expect(sources.map((s) => [s.label, s.url])).toEqual([
      [1, shortDoc.url],
      [2, shortDoc.url],
      [3, other.url],
    ]);
    expect(text).toBe("Both [1](cite:1) [3](cite:3).");
  });

  test("on a long page a one-character Chinese query retrieves the matching passage", async () => {
    const llm = createFakeLlm([{ text: ["白蚁 [1]."] }]);
    const { sources } = await drain(
      ask({ question: "蚁", docs: [zhDoc], history: [] }, llm, opts()),
    );
    expect(sources.map((s) => s.chunkId)).toContain("c1");
    expect(sources.map((s) => s.chunkId)).not.toContain("c4");
  });

  test("a follow-up that omits its subject still retrieves the previous topic, within budget", async () => {
    const llm = createFakeLlm([{ text: ["ok"] }]);
    const longAnswer = "很长的回答。".repeat(3000);
    const history = [
      { question: "老读者的问题", answer: longAnswer },
      { question: "银发数字课堂有多少人参加", answer: "两千三百人次 [4]。" },
    ];
    const { sources } = await drain(
      ask({ question: "后来呢", docs: [zhDoc], history }, llm, opts()),
    );
    expect(sources.map((s) => s.chunkId)).toContain("c4");
    const [call] = llm.calls;
    expect(call && requestTokens(call)).toBeLessThanOrEqual(CONTEXT_TOKENS);
    expect(call?.messages.some((m) => m.content === longAnswer)).toBe(false);
  });

  test("cancelling an answer ends it as cancelled with no text after the abort", async () => {
    const controller = new AbortController();
    const llm = createFakeLlm([
      {
        text: ["first ", "second"],
        gate: async () => {
          if (llm.calls.length) controller.abort();
        },
      },
    ]);
    const { end, text } = await drain(
      ask({ question: "q", docs: [shortDoc], history: [] }, llm, opts(controller.signal)),
    );
    expect(text).toBe("");
    expect(end.outcome).toBe("cancelled");
  });
});
