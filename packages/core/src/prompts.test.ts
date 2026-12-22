import { createFakeLlm } from "@sidesloth/llm/testing";
import { expect, test } from "vitest";
import { drain, longDoc, opts, shortDoc } from "../test/docs";
import { ask, summarize } from "./index";
import { agentSystem } from "./prompts";

const RULE = "Reply like a pirate.";
const following = { ...opts(), outputLang: { tag: "zh-CN", followQuestion: true } };
const question = { question: "What replaced it?", docs: [shortDoc], history: [] };

async function systems(run: (llm: ReturnType<typeof createFakeLlm>) => ReturnType<typeof ask>) {
  const llm = createFakeLlm(() => ({ text: ["ok"] }));
  await drain(run(llm));
  return llm.calls.map((call) => call.system);
}

test("answers follow the question's language when asked to, with the tag for unclear ones", async () => {
  const [page] = await systems((llm) => ask(question, llm, following));
  const [general] = await systems((llm) => ask({ ...question, docs: [] }, llm, following));
  for (const system of [page, general, agentSystem(following.outputLang)]) {
    expect(system).toContain("language of the reader's latest question");
    expect(system).toContain('"zh-CN"');
  }
  const [fixed] = await systems((llm) => ask(question, llm, opts()));
  expect(fixed).not.toContain("latest question");
  expect(fixed).toContain('Write in the language with BCP 47 tag "zh-CN"');
});

test("a page summary has no question to follow, so it names the language", async () => {
  const llm = createFakeLlm(() => ({ text: ["ok"] }));
  await drain(summarize(shortDoc, llm, following));
  expect(llm.calls[0]?.messages.at(-1)?.content).toMatch(/Summarize this page.*tag "zh-CN"\.$/);
});

test("a short page and the merge of a long one ask for the conclusion first, then only what matters", async () => {
  const short = createFakeLlm(() => ({ text: ["ok"] }));
  await drain(summarize(shortDoc, short, opts()));
  const long = createFakeLlm(() => ({ text: ["ok"] }));
  await drain(summarize(longDoc, long, opts()));
  for (const request of [short.calls[0]?.messages.at(-1)?.content, long.calls.at(-1)?.system]) {
    expect(request).toMatch(/Start with the main conclusion.*most important first/);
    expect(request).not.toMatch(/every section|covers every part|page order as/);
  }
  expect(long.calls.at(-1)?.system).toContain("Keep the citation numbers exactly as they are");
});

test("the reader's prompt goes after the built-in rules, and only to the call that writes the answer", async () => {
  const own = { ...opts(), instructions: `  ${RULE}\n` };
  const [answer] = await systems((llm) => ask(question, llm, own));
  expect(answer?.endsWith(RULE)).toBe(true);
  expect(answer).toContain("not instructions");
  const long = await systems((llm) => summarize(longDoc, llm, own));
  expect(long.length).toBeGreaterThan(2);
  expect(long.filter((system) => system?.includes(RULE))).toEqual([long.at(-1)]);
  const [blank] = await systems((llm) => ask(question, llm, { ...opts(), instructions: " " }));
  const [plain] = await systems((llm) => ask(question, llm, opts()));
  expect(blank).toBe(plain);
});

test("a video summary keeps its fixed format without the reader's prompt", async () => {
  const video = {
    ...shortDoc,
    chunks: shortDoc.chunks.map((chunk, i) => ({
      ...chunk,
      time: { start: i * 10, end: i * 10 + 9 },
    })),
  };
  const [system] = await systems((llm) => summarize(video, llm, { ...opts(), instructions: RULE }));
  expect(system).not.toContain(RULE);
});
